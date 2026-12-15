# Advanced topics

How the verification network decides things that money depends on: who sits
on a committee, how a committee votes, how a verdict is challenged, and how
validators earn and lose standing. Each section says what exists, which file
it lives in, and where it currently stops. Webhooks and payment rail
callbacks are covered in [WEBHOOKS.md](WEBHOOKS.md).

## 1. Committees

### Who can be drawn

| step | file | rule |
|---|---|---|
| Staking tiers | `src/modules/validators/staking-tiers.ts` | Bronze, silver, gold, platinum at 1x, 5x, 20x, 100x `VALIDATOR_MIN_STAKE_WEI`, weights 1, 2, 4, 8. Below the minimum: no tier, never drawn. |
| Eligible set | `src/modules/validators/validator-set.cache.ts` | Active, staked validators, cached per epoch (`VALIDATOR_SET_EPOCH_SECONDS`). |
| Reputation gate | `src/modules/eligibility/eligibility.service.ts` | Validators whose effective reputation is below the job policy's `minReputationScore` are left out. Unrated validators count with the neutral score. |
| Draw | `selectWeighted` in `staking-tiers.ts` | Weighted sampling without replacement (Efraimidis-Spirakis), seeded with the job id. |

The draw is reproducible: anyone holding the validator set
(`GET /validators/set`), the policy version and the job id gets the same
committee. A validator cannot improve its odds by registering early or late.

When the policy sets a minimum reputation and nobody reaches it, the job
fails with `job.failed` ("no staked validator meets the reputation minimum of
the policy"). It is not handed to the placeholder committee: that would
bypass the gate. The placeholder (`self-validator`) is only used when no
validator is staked at all and the policy asks for no reputation.

`GET /policies/:id/eligible-validators` shows every staked validator with its
score and whether the policy admits it.

### Policy versions

Every change to a policy (`PUT /policies/:id`) writes an immutable version
with a sha256 content hash of its canonical rules
(`src/modules/policies/policy-snapshot.ts`). A job is pinned to the version
current at submission, or to one it names with `policyVersion`; its
`policyVersion` and `policyHash` are part of the job. The reputation gate of
a job uses the pinned version, so tightening or relaxing a policy affects new
jobs only.

### Where it stops

- `PATCH /validators/:id/stake` still sets the bonded stake directly. It is an
  operator tool; validators leave through the withdrawal queue (section 4).
- The tier weights are fixed in code; only the minimum stake is configured.

## 2. Voting

Two verdict modes exist (`verdictMode` on the job):

- `instant`: the coordinator issues the verdict as soon as the committee is
  drawn. Every committee member signs it.
- `commit_reveal`: the committee votes in two phases, and the verdict follows
  from the tally.

### Commit-reveal

`src/modules/commit-reveal/commit-reveal.service.ts`.

1. **Commit** (`POST /jobs/:id/commitments`): a member publishes
   `keccak256(jobId, validatorId, outcome, salt)` signed with its registered
   key. Job and validator are in the preimage, so a commitment cannot be
   replayed for another job or copied by another member.
2. **Reveal** (`POST /jobs/:id/reveals`): once every member has committed or
   the commit deadline (`COMMIT_PHASE_SECONDS` after assignment) has passed,
   members open their vote with the salt. Revealing earlier is refused: it
   would show the vote to members who can still commit.
3. **Finalize**: the round closes when every commitment is revealed, or on
   `POST /jobs/:id/finalize` after the reveal deadline. With
   `QUORUM_TIMEOUT_SWEEP_MS` set, a sweep closes expired rounds on its own;
   `POST /rounds/timeouts/sweep` runs it once.

`GET /jobs/:id/commitments` shows phase, deadlines, commitments and tally.
Salts are never returned.

### Quorum

`src/modules/quorum/` holds the tally as pure functions and a stateless
`QuorumTallyService`. The rules are copied onto the job when the committee is
assigned (`quorumWeighting`, `quorumThresholdBps`, `committeeWeights`), so a
configuration change never alters a round in flight.

| setting | default | meaning |
|---|---|---|
| `QUORUM_WEIGHTING` | `stake` | `stake`: a vote weighs the member's stake at assignment; `equal`: one member, one vote |
| `QUORUM_THRESHOLD_BPS` | `5001` | share of the committee weight one outcome needs, 5001 (strict majority) to 10000 (unanimous) |
| `quorumThresholdBps` on `POST /jobs` | none | a submitter may ask for a stricter threshold for its job |

The denominator is the weight of the **whole committee**, not of the votes
cast. A member that stays silent keeps its weight in the denominator, so
silence never makes it easier for the others to reach a verdict. A threshold
above one half means at most one outcome can reach it. Jobs assigned before
stake weighting existed vote one-per-member at a strict majority.

`src/modules/quorum/quorum-tally.property.spec.ts` checks these properties for
every possible ballot of a five-member committee and for thousands of random
stake-weighted committees.

### Quorum timeout fallback

A round that ends without a quorum (members stayed silent, or the vote split)
is widened instead of failed, up to `QUORUM_MAX_EXPANSIONS` times
(default 1):

- `QUORUM_EXPANSION_SIZE` more validators (default: as many as the committee
  has) are drawn from outside it, through the same reputation gate, seeded
  with `<jobId>:expansion:<n>`;
- a new commit and reveal window opens; votes already revealed still count;
- members seated before the expansion that never committed cannot commit any
  more (`expandedFrom`), because they may have seen the revealed votes;
- while the new members commit, `GET /jobs/:id/commitments` hides the
  outcomes revealed so far, for the same reason.

Only when no expansion is left, or nobody is left to draw, does the job fail.

## 3. Disputes

### Lifecycle

| status | how it gets there |
|---|---|
| `open` | `POST /disputes` against a session's verdict |
| `escalated` | set by operators directly; there is no endpoint for it yet. It behaves like `open` |
| `resolved` | `PATCH /disputes/:id/resolve` with a resolution and optionally an `outcome` |
| `appealed` | `POST /disputes/:id/appeal` within `APPEAL_WINDOW_HOURS` of the resolution |

Escalation and appeals are what matter for money: the payment rail holds the
escrow of a disputed session until it is told how the dispute ended.

The `outcome` is what the resolution means for the verdict: `upheld` (it
stands) or `overturned` (it was wrong). A resolution without an outcome says
nothing about the verdict and triggers nothing.

### Evidence

`POST /disputes/:id/evidence` attaches evidence as a URI (https, ipfs or ar)
with its sha256 content hash; content sent inline (base64) is hashed and
checked on upload. A dispute takes at most
`DISPUTE_MAX_EVIDENCE` items and none once resolved. `POST .../verify`
recomputes the hash of content handed in later.

### Appeals

`src/modules/disputes/appeal-quorum.ts`. One appeal round per dispute:

- the panel is `committee size x APPEAL_PANEL_MULTIPLIER + 1` validators
  (7 for a committee of 3), drawn by stake weight from validators that did
  **not** sign the verdict;
- members vote `uphold` or `overturn` with an EIP-191 signature of
  `prom-appeal:<appealId>:<vote>`;
- reversing the resolution takes two thirds of the panel; the appeal is
  decided as soon as the result can no longer change, or at the end of
  `APPEAL_VOTING_HOURS`, where silence counts for the existing resolution.

### Consequences

An `overturned` outcome, at first instance or on appeal:

1. records a lost dispute in the reputation of every signer;
2. raises a slashing proposal per signer for `SLASHING_FRACTION_BPS` of its
   stake (section 4);
3. is pushed to the payment rail with `settlement: reverse_verdict`.

An appeal that reinstates a verdict withdraws the proposals not yet executed.
Executed slashes are not reversed automatically; an operator has to restore
the stake.

## 4. Stake, slashing and unbonding

### Slashing

`src/modules/slashing/`. Proposals are not slashes: an operator approves or
rejects them (`PATCH /slashing/proposals/:id/approve|reject`). Approval
executes the slash:

1. the amount is taken from the bonded stake, and what that cannot cover from
   the validator's unbonding withdrawals, most recent first;
2. the slashed amount is split: `SLASHING_REWARD_SHARE_BPS` (default 50%) to
   the honest validators of the job (committee members that did not sign the
   overturned verdict, pro rata to stake), the rest and any rounding dust to
   the treasury;
3. the shares are recorded as pending rewards
   (`GET /slashing/proposals/:id/rewards`) until the payout transaction
   (`SlashingRewards.distributeRewards`) is marked with
   `PATCH /slashing/proposals/:id/rewards/paid`.

For an instant verdict every committee member signed it, so nobody was
honest and the treasury takes the whole slash.

### Unbonding

`src/modules/validators/unbonding.service.ts`. Stake leaves through a queue:

- `POST /validators/:id/withdrawals` moves the amount out of the bonded stake
  at once, so it stops buying committee weight;
- it is released after `UNBONDING_PERIOD_HOURS` (default 168) by
  `POST /validators/withdrawals/release` or the sweep (`UNBONDING_SWEEP_MS`);
- until then it is still slashable: signing a bad verdict and leaving before
  the dispute is decided does not protect the stake;
- what stays bonded must be zero or at least the minimum stake;
- an exit (`DELETE /validators/:id`) queues the whole stake; an unbonding
  withdrawal can be cancelled (bonded again) while the validator is
  registered.

### Where it stops

Released withdrawals and paid rewards are bookkeeping: the transfers on chain
are sent by an operator and only recorded here.

## 5. Reputation

### Score

`src/modules/reputation/`. Each validator has averages of how its verdicts
held up (`accuracy`), its availability (`uptime`) and the share of lost
disputes (`disputeLossRate`), combined as

    score = 0.5 accuracy + 0.3 uptime + 0.2 (1 - disputeLossRate)

Observations come from the verdict flow: committee members of a completed job
are recorded as accurate, members that revealed the losing outcome as
inaccurate, signers of an overturned verdict as having lost a dispute.

### Decay

Evidence goes stale with a half-life of `REPUTATION_HALF_LIFE_DAYS`
(default 30):

- when a new observation is folded in, older ones are discounted by the time
  since the last one, so recent behaviour dominates;
- when the score is read, its distance from `REPUTATION_NEUTRAL_SCORE`
  shrinks with the time since the last observation, so an idle validator
  drifts back to "unknown" instead of keeping a rank, or a stain, it no
  longer earns.

The **effective** score (after decay) is what rankings and the reputation
gate use.

### Public API

All reputation reads are public and cacheable for 30 seconds:

| endpoint | answer |
|---|---|
| `GET /reputation?type=validator&page=&limit=` | ranked by effective score, with rank and percentile |
| `GET /reputation/distribution?type=validator` | count, mean, min, max, p10 to p90 |
| `GET /reputation/:entityId` | components, raw and effective score, rank, percentile, population |
| `GET /reputation/:entityId/history?limit=&before=` | the observations behind the score, newest first |

Ranks are competition ranks (equal scores share one); the percentile is the
share of the same type scoring lower, ties counting half.

### Where it stops

`uptime` is not fed by the heartbeat checks yet; suspensions affect who can be
drawn, not the score. Rankings are computed in memory per type, which is fine
for validator counts in the thousands.
