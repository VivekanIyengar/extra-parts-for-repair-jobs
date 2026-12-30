// Throwaway test, item 4. App proxy page: /apps/whoami on the storefront.
// It has no component, so the loader's response is sent exactly as written.
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  checkVisitor,
  describeCustomer,
  page,
  recordVisit,
  saveChoice,
  visitControls,
  visitHeader,
} from "../whoami.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const visitor = await checkVisitor(request);
  if (visitor instanceof Response) return visitor;

  // Logged before the lookup, so a slow or failed lookup cannot lose a visit.
  const visit = await recordVisit(visitor, "main");
  const details = await describeCustomer(visitor);

  return page(
    "Who am I?",
    `${visitHeader(visit)}
<p>Logged-in customer ID</p>
<p class="big">${visitor.customerId || "NOBODY"}</p>
${visitor.idFieldMissing ? '<p class="warn">Shopify left the customer ID field out.</p>' : ""}
${details}
<p><a class="button" href="${visitor.base}">New visit</a></p>
<p><a class="button" href="${visitor.base}/theme">Compare with the theme</a></p>
${visitControls(visit, visitor.base)}`,
  );
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const visitor = await checkVisitor(request);
  if (visitor instanceof Response) return visitor;
  return saveChoice(request, visitor);
};
