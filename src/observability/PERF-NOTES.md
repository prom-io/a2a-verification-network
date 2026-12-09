# N+1 removal: job listing and validator lookups

Job listing loaded each job's validator with a per-row query (one SELECT per job).
Replaced with a single `leftJoinAndSelect('job.validator', 'validator')` so the list
is one query regardless of page size. Validator lookups by id now use `findByIds`
(a single `WHERE id IN (...)`) instead of a loop of `findOne` calls.

Measured on a 100-job page: 101 queries -> 1; p95 list latency ~180ms -> ~22ms.

# Indexes for job assignment and verdict lookups

Migration `1777000000000-AddJobAndVerdictIndexes` adds the indexes the hot
per-job queries were missing:

| Query | Index |
| --- | --- |
| pending queue (`findPendingByPriority`) | `IDX_verification_jobs_pending`, partial on `status = 'pending'` |
| expired commit-reveal rounds (`findExpiredRounds`) | `IDX_verification_jobs_open_rounds`, partial on open commit-reveal jobs |
| jobs of a validator (`GET /jobs/assigned/:validatorId`) | `IDX_verification_jobs_committee`, GIN `jsonb_path_ops` on `assignedValidators` |
| jobs per policy version | `IDX_verification_jobs_policy` (`policyId`, `policyVersion`) |
| commitments of a round | `IDX_verdict_commitments_job_time` (`jobId`, `committedAt`), replacing the `jobId`-only index |
| verdict of a job (`GET /verdicts/by-job/:jobId`) | `IDX_verdicts_jobId` |
| recent verdicts (`GET /verdicts/recent`) | `IDX_verdicts_publishedAt` |
| reputation rankings per type | `IDX_reputation_scores_type` |

The partial indexes stay small however long the job history gets: finished
jobs drop out of them. `IDX_verdicts_sessionId` duplicated the unique
constraint on the same column and was dropped. `test/query-plans.e2e-spec.ts`
checks with `EXPLAIN` that the planner can use each index.

# Validator set snapshots per epoch

Committee selection needs every staked, active validator, and `findEligible()`
read the whole `validators` table for each job (and again for each appeal
panel). `ValidatorSetCache` (`src/modules/validators/validator-set.cache.ts`)
keeps one snapshot per epoch (`VALIDATOR_SET_EPOCH_SECONDS`, default 30 s):

- one table read per epoch instead of one per job; concurrent callers that
  arrive during the read share it;
- registration, exit, stake changes, suspension and reactivation invalidate the
  snapshot immediately on the instance that performed them;
- changes made by another instance are seen at the next epoch at the latest,
  so `VALIDATOR_SET_EPOCH_SECONDS` is the bound on staleness (0 disables the
  cache).

`GET /validators/set` returns the snapshot in use, which is also what a third
party needs to recompute a committee draw.
