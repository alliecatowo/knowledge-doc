import { betterAuth } from "better-auth/minimal";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { drizzle } from "drizzle-orm/d1";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { unavailable, type Bindings } from "./types";

const stamp = (field: string) => integer(field, { mode: "timestamp_ms" });
const dates = () => ({
  createdAt: stamp("createdAt").notNull(),
  updatedAt: stamp("updatedAt").notNull(),
});
const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("emailVerified", { mode: "boolean" }).notNull(),
  image: text("image"),
  ...dates(),
});
const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: text("userId").notNull(),
  expiresAt: stamp("expiresAt").notNull(),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
  ...dates(),
});
const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("accountId").notNull(),
  providerId: text("providerId").notNull(),
  userId: text("userId").notNull(),
  accessToken: text("accessToken"),
  refreshToken: text("refreshToken"),
  idToken: text("idToken"),
  accessTokenExpiresAt: stamp("accessTokenExpiresAt"),
  refreshTokenExpiresAt: stamp("refreshTokenExpiresAt"),
  scope: text("scope"),
  password: text("password"),
  ...dates(),
});
const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: stamp("expiresAt").notNull(),
  ...dates(),
});
export function auth(env: Bindings) {
  if (
    !env.AUTH_SECRET ||
    !env.APP_ORIGIN ||
    !env.GITHUB_CLIENT_ID ||
    !env.GITHUB_CLIENT_SECRET
  ) {
    throw unavailable(
      "GitHub sign-in needs APP_ORIGIN, AUTH_SECRET and GitHub App client credentials.",
    );
  }
  return betterAuth({
    baseURL: env.APP_ORIGIN,
    secret: env.AUTH_SECRET,
    trustedOrigins: [env.APP_ORIGIN],
    database: drizzleAdapter(drizzle(env.DB), {
      provider: "sqlite",
      schema: { user, account, session, verification },
      transaction: false,
    }),
    advanced: {
      database: { generateId: () => crypto.randomUUID() },
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    account: { encryptOAuthTokens: true, accountLinking: { enabled: false } },
    socialProviders: {
      github: {
        clientId: env.GITHUB_CLIENT_ID,
        clientSecret: env.GITHUB_CLIENT_SECRET,
      },
    },
    logger: { disabled: true },
  });
}
