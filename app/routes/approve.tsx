// The car owner's page, on the app's own address. Public, with no login.
// It has no component, so the responses are sent exactly as written.
import type { LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { orders } from "../orders.server";
import { handleOwnerPage } from "../owner-page.server.mjs";

const answer = ({ request }: LoaderFunctionArgs) =>
  handleOwnerPage(
    {
      db,
      startOrder: orders.start,
      appUrl: process.env.SHOPIFY_APP_URL || "",
    },
    request,
  );

export { answer as action, answer as loader };
