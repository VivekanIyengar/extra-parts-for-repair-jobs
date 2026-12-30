import type { ActionFunctionArgs } from "react-router";
import { authenticate, sessionStorage } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Delete even when no usable session was loaded: uninstalling retires its
  // tokens, so an expired one can't be renewed. Running this twice is harmless.
  const saved = await sessionStorage.findSessionsByShop(shop);
  await sessionStorage.deleteSessions(saved.map(({ id }) => id));

  return new Response();
};
