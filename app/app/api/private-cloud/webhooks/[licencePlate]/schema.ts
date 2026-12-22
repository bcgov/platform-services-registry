import { z } from 'zod';

const licencePlateParamSchema = z.object({
  licencePlate: z.string().trim().min(1),
});

export const getPathParamSchema = licencePlateParamSchema;

export const putPathParamSchema = licencePlateParamSchema;

export const deletePathParamSchema = licencePlateParamSchema;
