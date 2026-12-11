/**
 * Middleware identities reported in User Agent V2.
 *
 * Usage criteria and ID reservations:
 * 0x0001-0x7FFF : Microsoft-defined/reserved large-scale apps
 * 0x8000-0xBFFF : Reserved for small-scale use
 * 0xC000-0xFFFF : Public/developer use
 *
 * Values are reported alongside the Tedious driver name and must never be
 * reassigned once released.
 */
export enum ApplicationId {
  Unknown = 0,
  NodeMssql = 0x0001,
  TypeOrm = 0x0004,
  Sequelize = 0x0002,
  Knex = 0x0003,
  Prisma = 0x0005,
  SqlTools = 0x000A,
  MikroOrm = 0x0006,
  N8n = 0x0008,
  NodeRedMssqlPlus = 0x0009,
  LoopBack = 0x0007,
  Drizzle = 0x000B
}
