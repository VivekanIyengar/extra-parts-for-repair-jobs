import { PrismaClient } from "@prisma/client";
import { getDevDatabaseUrls } from "./database-check.server.mjs";

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
}

// Stops here, before connecting, unless both strings are for the dev branch.
const createClient = () =>
  new PrismaClient({ datasourceUrl: getDevDatabaseUrls().databaseUrl });

const prisma = global.prismaGlobal ?? createClient();
if (process.env.NODE_ENV !== "production") global.prismaGlobal = prisma;

export default prisma;
