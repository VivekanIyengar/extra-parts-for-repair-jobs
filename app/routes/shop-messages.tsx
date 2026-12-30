// Where shop software sends its signed messages. On the app's own address.
import type { ActionFunctionArgs } from "react-router";
import db from "../db.server";
import { handleJobMessage } from "../job-messages.server.mjs";
import { ShopSecretError, readShopSecrets } from "../shop-signing.mjs";

export const action = ({ request }: ActionFunctionArgs) => {
  let secrets;
  try {
    secrets = readShopSecrets();
  } catch (error) {
    // Without good secrets, every message is refused.
    console.error(
      `shop-messages: ${error instanceof ShopSecretError ? error.message : "the secrets could not be read."}`,
    );
    return Response.json({ error: "The app is not set up" }, { status: 500 });
  }
  return handleJobMessage({ db, secrets }, request);
};

export const loader = () => new Response("Not found", { status: 404 });
