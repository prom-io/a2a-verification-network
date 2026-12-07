import { PartialType } from '@nestjs/swagger';
import { CreatePolicyDto } from './create-policy.dto';

/** Fields to change; the result becomes the next version of the policy. */
export class UpdatePolicyDto extends PartialType(CreatePolicyDto) {}
