import { z } from 'zod';

export const counterSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,18})$/)
  .refine((value) => value.length < 19 || (value.length === 19 && value <= '9223372036854775807'));
