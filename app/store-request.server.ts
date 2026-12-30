// Connects the store page routes to the real database and Shopify.
import type { LoaderFunctionArgs } from "react-router";
import db from "./db.server";
import { orders } from "./orders.server";
import { authenticate } from "./shopify.server";
import { storePage } from "./store-pages.server.mjs";

const answer = (
  { request, params }: LoaderFunctionArgs,
  isPicking: boolean,
  list?: "settings" | "waiting",
) =>
  storePage(
    {
      db,
      checkProxy: authenticate.public.appProxy,
      buttonSecret: process.env.SHOPIFY_API_SECRET || "",
      startOrder: orders.start,
      appUrl: process.env.SHOPIFY_APP_URL || "",
    },
    request,
    {
      list,
      jobId: params.id,
      isPicking,
      sku: params.sku,
      requestId: params.requestId,
      action: params.action,
    },
  );

/** The list of jobs, or one job. */
export const showJobs = (args: LoaderFunctionArgs) => answer(args, false);

/** The parts for one job, one part, or a press of its button. */
export const pickPart = (args: LoaderFunctionArgs) => answer(args, true);

/** The shop owner's settings. */
export const showSettings = (args: LoaderFunctionArgs) =>
  answer(args, false, "settings");

/** What waits for an advisor. */
export const showWaiting = (args: LoaderFunctionArgs) =>
  answer(args, false, "waiting");

/** Everything that is done with one requested part. */
export const changeRequest = (args: LoaderFunctionArgs) => answer(args, false);
