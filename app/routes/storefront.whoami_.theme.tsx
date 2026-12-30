// Throwaway test, item 4. App proxy page: /apps/whoami/theme on the storefront.
//
// COMPARISON ONLY. Shopify fills in the theme's values after this response
// leaves the server, and a browser can change what it shows. The app never
// receives them and must never trust them.
import type { LoaderFunctionArgs } from "react-router";
import {
  NO_STORE,
  checkVisitor,
  documentHtml,
  recordVisit,
  visitControls,
  visitHeader,
} from "../whoami.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const visitor = await checkVisitor(request);
  if (visitor instanceof Response) return visitor;
  const visit = await recordVisit(visitor, "theme");

  // Only values made or checked by the server go into the Liquid: a customer ID
  // of digits, a visit number, a time and the checked page address.
  const madeAt = Math.floor(visit.time.getTime() / 1000);
  const body = `
{%- assign server_id = "${visitor.customerId}" -%}
{%- assign theme_id = customer.id | append: "" -%}
{%- assign copy_age = "now" | date: "%s" | minus: ${madeAt} -%}
${visitHeader(visit)}
{% if copy_age > 60 %}<p class="bad">SAVED COPY: Shopify filled in this page {{ copy_age }} seconds after the app made it. Do not use this comparison.</p>{% endif %}
{% if server_id == theme_id %}<p class="big good">AGREE</p>{% else %}<p class="big bad">DISAGREE</p>{% endif %}
<dl>
<dt>ID the app's server received</dt><dd>{% if server_id == "" %}NOBODY{% else %}{{ server_id }}{% endif %}</dd>
<dt>Theme: customer.id</dt><dd>{% if theme_id == "" %}NOBODY{% else %}{{ theme_id }}{% endif %}</dd>
<dt>Theme: customer.current_company</dt><dd>{{ customer.current_company.name | default: "none" | escape }}</dd>
<dt>Theme: customer.current_location</dt><dd>{{ customer.current_location.name | default: "none" | escape }}</dd>
</dl>
<p>Comparison only. A browser could fake the theme values, so the app never uses them.</p>
<p><a class="button" href="${visitor.base}/theme">New visit</a></p>
<p><a class="button" href="${visitor.base}">Back to the first page</a></p>
${visitControls(visit, visitor.base)}`;

  return visitor.context.liquid(documentHtml("Compare with the theme", body), {
    layout: false,
    headers: NO_STORE,
  });
};
