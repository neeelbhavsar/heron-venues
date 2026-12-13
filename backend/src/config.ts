import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

/** All configuration comes from environment variables (12-factor; ECS task definitions on AWS). */
const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3000),
  INSTANCE_ID: z.string().default('api'),
  LOG_LEVEL: z.string().default('info'),

  DATABASE_HOST: z.string().default('localhost'),
  DATABASE_PORT: z.coerce.number().default(3306),
  DATABASE_USER: z.string().default('heron'),
  DATABASE_PASSWORD: z.string().default('heron'),
  DATABASE_NAME: z.string().default('heron'),
  DATABASE_POOL_SIZE: z.coerce.number().default(10),

  REDIS_URL: z.string().default('redis://localhost:6379'),

  S3_BUCKET: z.string().default('heron-venues'),
  S3_REGION: z.string().default('us-east-1'),
  // Leave S3_ENDPOINT empty on AWS; set it for MinIO / LocalStack / SeaweedFS.
  S3_ENDPOINT: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool,
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),

  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().default(1025),
  SMTP_SECURE: bool,
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().default('Heron Venues <no-reply@heron.local>'),

  APP_URL: z.string().default('http://localhost:8080'),
  SESSION_TTL_HOURS: z.coerce.number().default(72),
  COOKIE_SECURE: bool,
  // 32 bytes, base64. Encrypts organisers' government ID numbers at rest.
  FIELD_ENCRYPTION_KEY: z.string().min(40),

  API_RATE_LIMIT_PER_MINUTE: z.coerce.number().default(120),
  WEBHOOK_ALLOW_PRIVATE_TARGETS: bool,
});

export type Config = z.infer<typeof schema>;

export const config: Config = schema.parse(process.env);
