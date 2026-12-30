// Where our helper program asks to go on with unfinished orders. On the app's own
// address, so every question must be signed.
import type { ActionFunctionArgs } from "react-router";
import { handleContinue } from "../order-runner.server.mjs";
import { orders } from "../orders.server";

export const action = ({ request }: ActionFunctionArgs) =>
  handleContinue(
    {
      secret: process.env.SHOPIFY_API_SECRET || "",
      continueAll: orders.continueAll,
    },
    request,
  );

export const loader = () => new Response("Not found", { status: 404 });
