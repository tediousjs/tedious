/**
 * Middleware identities reported in User Agent V2.
 *
 * These are Tedious-defined IDs in the public/developer range, not
 * Microsoft-assigned registrations. Existing values must not be reassigned.
 */
export enum RegisteredApplication {
  Unknown = 0,
  NodeMssql = 0xC000,
  Sequelize = 0xC001,
  Knex = 0xC002,
  TypeOrm = 0xC003,
  Prisma = 0xC004,
  MikroOrm = 0xC005,
  LoopBack = 0xC006,
  N8n = 0xC007,
  NodeRedMssqlPlus = 0xC008,
  SqlTools = 0xC009,
  Drizzle = 0xC00A
}
