import { z } from "zod";

export const statusResponseSchema = z.object({
  status: z.literal("ok"),
  version: z.literal(1),
});

export type StatusResponse = z.infer<typeof statusResponseSchema>;
