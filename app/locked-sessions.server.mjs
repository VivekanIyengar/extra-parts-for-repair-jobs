// Session storage for the app AND the scripts. This is the only place that
// renews an access token, and only one renewal per store can run at a time.
//
// The lock is a row lock (SELECT ... FOR UPDATE) on the saved session. It
// belongs to one transaction, so it works through Neon's pooler, and the
// database drops it when the transaction ends for any reason.
//
// Never put a caught error in a message here: it can contain tokens.
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";

const SECOND = 1000;

// The Shopify library renews by itself 5 minutes before expiry, without a
// lock. Renewing at 6 minutes means it never needs to.
export const RENEW_BEFORE_EXPIRY = 6 * 60 * SECOND;

// Each limit must be longer than the one before it.
export const LIMITS = {
  shopifyReply: 10 * SECOND, // then give up on the request
  idleHolder: 15 * SECOND, // then the database ends a frozen program's lock
  lockWait: 20 * SECOND, // then a waiting program gives up
  transaction: 40 * SECOND, // waiting + Shopify's reply + saving
};

/** An error whose message is safe to print. */
export class SessionError extends Error {}

const needsRenewal = (expires) =>
  Boolean(expires) && expires.getTime() - Date.now() <= RENEW_BEFORE_EXPIRY;

/** Asks Shopify once. Returns null if the refresh token no longer works. */
async function requestNewTokens(shop, refreshToken, credentials) {
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop))
    throw new SessionError("The saved session has an unexpected store name.");
  let response;
  let body;
  try {
    response = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_id: credentials.apiKey,
        client_secret: credentials.apiSecretKey,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(LIMITS.shopifyReply),
    });
    body = await response.json();
  } catch {
    throw new SessionError(
      response && !response.ok
        ? `Shopify refused the renewal (HTTP ${response.status}). The saved session was not changed.`
        : "Shopify's reply to the renewal never arrived or could not be read. The saved session was not changed, and the next request will try again.",
    );
  }
  // Shopify's docs say invalid_grant; its library checks for invalid_request.
  if (
    response.status === 401 &&
    ["invalid_grant", "invalid_request"].includes(body?.error)
  )
    return null;
  if (!response.ok)
    throw new SessionError(
      `Shopify refused the renewal (HTTP ${response.status}). The saved session was not changed.`,
    );
  if (
    !body?.access_token ||
    !body.refresh_token ||
    !(body.expires_in > 0) ||
    !(body.refresh_token_expires_in > 0)
  )
    throw new SessionError(
      "Shopify's renewal reply was incomplete. The saved session was not changed.",
    );
  const after = (seconds) => new Date(Date.now() + seconds * SECOND);
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expires: after(body.expires_in),
    refreshTokenExpires: after(body.refresh_token_expires_in),
    ...(body.scope ? { scope: body.scope } : {}),
  };
}

export class LockedSessionStorage extends PrismaSessionStorage {
  #db;
  #getCredentials;
  #running = new Map();

  /**
   * @param {import("@prisma/client").PrismaClient} db
   * @param {{ getCredentials: () => Promise<{ apiKey: string, apiSecretKey: string }> }} options
   *   Errors from getCredentials must be safe to print.
   */
  constructor(db, { getCredentials }) {
    super(db);
    this.#db = db;
    this.#getCredentials = getCredentials;
  }

  // The library's version prints raw database errors, which show the host name,
  // and stays broken if the database was away at startup. Each call below
  // reports its own failure instead.
  async pollForTable() {}

  /** The Shopify library calls this before every use of a saved session. */
  async loadSession(id) {
    return (await this.loadSessionInfo(id)).session;
  }

  /**
   * Like loadSession, and says what happened: `renewed` if this call renewed
   * the token, `waited` if another program had just done it.
   */
  async loadSessionInfo(id) {
    const session = await this.readSession(id);
    if (!session || session.isOnline || !needsRenewal(session.expires))
      return { session, renewed: false, waited: false };

    // Requests in the same program share one renewal.
    let renewal = this.#running.get(id);
    if (!renewal) {
      renewal = this.#renew(id).finally(() => this.#running.delete(id));
      this.#running.set(id, renewal);
    }
    const result = await renewal;
    return {
      // Without a session, the library asks for a new sign-in. Returning the
      // old one instead would make it try its own renewal, with no lock.
      session: result === "dead" ? undefined : await this.readSession(id),
      renewed: result === "renewed",
      waited: result === "waited",
    };
  }

  /** Reads the saved session and never renews it. */
  async readSession(id) {
    return this.#hideDetails("load", () => super.loadSession(id));
  }

  async #renew(id) {
    // Can take a while in the scripts, so do it before taking the lock.
    const credentials = await this.#getCredentials();
    if (!credentials?.apiKey || !credentials.apiSecretKey)
      throw new SessionError("The app key or secret is missing.");
    try {
      return await this.#db.$transaction(
        async (tx) => {
          // "true" limits both settings to this transaction, as the pooler needs.
          await tx.$queryRaw`SELECT
            set_config('lock_timeout', ${`${LIMITS.lockWait}ms`}, true),
            set_config('idle_in_transaction_session_timeout', ${`${LIMITS.idleHolder}ms`}, true)`;
          await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${id} FOR UPDATE`;

          // Read again: another program may have renewed it while we waited.
          const saved = await tx.session.findUnique({ where: { id } });
          if (!saved) return "dead";
          if (!needsRenewal(saved.expires)) return "waited";
          if (
            !saved.refreshToken ||
            (saved.refreshTokenExpires &&
              saved.refreshTokenExpires.getTime() <= Date.now())
          )
            return "dead";
          const tokens = await requestNewTokens(
            saved.shop,
            saved.refreshToken,
            credentials,
          );
          if (!tokens) return "dead";
          await tx.session.update({ where: { id }, data: tokens });
          return "renewed";
        },
        { maxWait: 10 * SECOND, timeout: LIMITS.transaction },
      );
    } catch (error) {
      if (error instanceof SessionError) throw error;
      throw new SessionError(
        error?.meta?.code === "55P03"
          ? "Another renewal is still running after 20 seconds. Nothing was changed. Try again."
          : "The renewal could not be saved in the database. The next request will try again. Details are hidden because they may contain tokens.",
      );
    }
  }

  async storeSession(session) {
    return this.#hideDetails("save", async () => {
      if (session.accessToken) return super.storeSession(session);
      // The library is marking a rejected token as unusable. Skip that if the
      // session has been renewed since, or it would undo the renewal.
      await this.#db.session.updateMany({
        where: { id: session.id, refreshToken: session.refreshToken ?? null },
        data: { accessToken: "" },
      });
      return true;
    });
  }

  async deleteSession(id) {
    return this.#hideDetails("delete", () => super.deleteSession(id));
  }

  async deleteSessions(ids) {
    return this.#hideDetails("delete", () => super.deleteSessions(ids));
  }

  /**
   * @param {string} shop
   * @returns {ReturnType<PrismaSessionStorage["findSessionsByShop"]>}
   */
  async findSessionsByShop(shop) {
    return this.#hideDetails("load", () => super.findSessionsByShop(shop));
  }

  async #hideDetails(action, work) {
    try {
      return await work();
    } catch {
      throw new SessionError(
        `Could not ${action} the session in the database. Details are hidden because they may contain tokens.`,
      );
    }
  }
}
