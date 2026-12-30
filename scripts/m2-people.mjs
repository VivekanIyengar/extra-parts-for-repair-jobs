// Sets up the two repair shops and says who works there.
//   node scripts/m2-people.mjs                                  only shows
//   node scripts/m2-people.mjs save <shop> <customer number> <mechanic|advisor|shop-owner>
//   node scripts/m2-people.mjs remove <customer number>
//   node scripts/m2-people.mjs contact <shop> <customer number>  orders are in this name
//   node scripts/m2-people.mjs name <shop> <name>                can take a phone call
//   node scripts/m2-people.mjs remove-name <shop> <name>
//
// Reads the store and never changes it. Saves on Neon `dev` only.
import process from "node:process";
import { mayOrderAt } from "../app/order-shopify.server.mjs";
import { SHOPS } from "../app/shops.mjs";
import { SHOP, Stop, connect, isMain } from "./b2b-order-test.mjs";

const ROLES = ["mechanic", "advisor", "shop-owner"];

const SHOP_PLACES = /* GraphQL */ `
  query ShopPlaces {
    companies(first: 50) {
      nodes {
        name
        locations(first: 5) {
          nodes {
            id
          }
          pageInfo {
            hasNextPage
          }
        }
      }
      pageInfo {
        hasNextPage
      }
    }
  }
`;

const SHOP_PEOPLE = /* GraphQL */ `
  query ShopPeople($id: ID!) {
    companyLocation(id: $id) {
      roleAssignments(first: 50) {
        nodes {
          role {
            name
          }
          companyContact {
            id
            customer {
              id
              displayName
            }
          }
        }
        pageInfo {
          hasNextPage
        }
      }
    }
  }
`;

/** The shops with their location and contacts, as Shopify has them now. */
async function readShops(gql) {
  const { nodes, pageInfo } = (await gql(SHOP_PLACES, {})).companies;
  if (pageInfo.hasNextPage) throw new Stop("There are more than 50 companies.");
  return Promise.all(
    SHOPS.map(async ({ id, name }) => {
      const found = nodes.filter((company) => company.name === name);
      if (found.length !== 1)
        throw new Stop(
          `Expected one company named "${name}", not ${found.length}.`,
        );
      const places = found[0].locations;
      if (places.nodes.length !== 1 || places.pageInfo.hasNextPage)
        throw new Stop(`"${name}" must have exactly one location.`);
      const companyLocationId = places.nodes[0].id;
      const { roleAssignments } = (
        await gql(SHOP_PEOPLE, { id: companyLocationId })
      ).companyLocation;
      if (roleAssignments.pageInfo.hasNextPage)
        throw new Stop(`"${name}" has more than 50 people.`);
      const contacts = new Map();
      for (const { companyContact, role } of roleAssignments.nodes) {
        const { id: contactId, customer } = companyContact;
        const number = customer.id.split("/").at(-1);
        const known = contacts.get(number);
        contacts.set(number, {
          contactId,
          displayName: customer.displayName,
          // The same words as before every order, in order-steps.server.mjs.
          mayOrder:
            known?.mayOrder ||
            mayOrderAt(
              [{ companyLocation: { id: companyLocationId }, role }],
              companyLocationId,
            ),
        });
      }
      return { id, name, companyLocationId, contacts };
    }),
  );
}

/** Every order of the shop is in this contact's name, so they must be allowed. */
async function saveContact(db, shop, customerId, log) {
  const contact = shop.contacts.get(customerId);
  if (!contact)
    throw new Stop(
      `Customer ${customerId} is not a contact at ${shop.name}. Nothing was saved.`,
    );
  if (!contact.mayOrder)
    throw new Stop(
      `${contact.displayName} may not order for ${shop.name}'s location in Shopify. Nothing was saved.`,
    );
  const { count } = await db.shop.updateMany({
    where: { id: shop.id, companyLocationId: shop.companyLocationId },
    data: { companyContactId: contact.contactId },
  });
  if (!count) throw new Stop("Save a person of that shop first.");
  log(
    `Saved: ${shop.name}'s orders are in the name of ${contact.displayName}, who may order for its location.`,
  );
}

export async function people(gql, db, args, log = console.log) {
  const [action, ...rest] = args;
  if (action === "remove") {
    const { count } = await db.shopPerson.deleteMany({
      where: { customerId: rest[0] ?? "" },
    });
    return log(
      count
        ? `Removed ${rest[0]}. They see no jobs now.`
        : "Nobody has that number.",
    );
  }
  if (action === "name" || action === "remove-name") {
    const shopId = rest[0] ?? "";
    const name = rest.slice(1).join(" ").trim();
    if (!(await db.shop.findUnique({ where: { id: shopId } })))
      throw new Stop("Save a person of that shop first.");
    if (!name || name.length > 40)
      throw new Stop("Give a name of at most 40 characters.");
    const row = { shopId, name };
    if (action === "name") {
      await db.shopName.upsert({
        where: { shopId_name: row },
        create: row,
        update: {},
      });
      return log(`Saved: ${name} can take a phone call at ${shopId}.`);
    }
    const { count } = await db.shopName.deleteMany({ where: row });
    return log(
      count
        ? `Removed ${name} from ${shopId}. A saved yes keeps the name.`
        : "That name is not on the list.",
    );
  }
  if (action !== undefined && action !== "save" && action !== "contact")
    throw new Stop(
      'Use "save", "remove", "contact", "name", "remove-name", or nothing to only show.',
    );

  const shops = await readShops(gql);
  if (action) {
    const [shopId, customerId, role] = rest;
    const shop = shops.find(({ id }) => id === shopId);
    if (!shop)
      throw new Stop(
        `The shop must be ${SHOPS.map((s) => s.id).join(" or ")}.`,
      );
    if (action === "contact") {
      await saveContact(db, shop, customerId ?? "", log);
      return;
    }
    if (!ROLES.includes(role))
      throw new Stop(`The role must be ${ROLES.join(" or ")}.`);
    if (!shop.contacts.has(customerId))
      throw new Stop(
        `Customer ${customerId} is not a contact at ${shop.name}. Nothing was saved.`,
      );
    const { name, companyLocationId } = shop;
    const details = { name, store: SHOP, companyLocationId };
    await db.$transaction([
      db.shop.upsert({
        where: { id: shopId },
        create: { id: shopId, ...details },
        update: details,
      }),
      db.shopPerson.upsert({
        where: { customerId },
        create: { customerId, shopId, role },
        update: { shopId, role },
      }),
    ]);
    log(
      `Saved: ${shop.contacts.get(customerId).displayName} is ${role} at ${name}.\n`,
    );
  }

  const saved = new Map(
    (await db.shopPerson.findMany()).map((p) => [p.customerId, p]),
  );
  const savedShops = new Map(
    (await db.shop.findMany({ include: { names: true } })).map((s) => [
      s.id,
      s,
    ]),
  );
  for (const { id, name, contacts } of shops) {
    log(`${name}  (${id})`);
    const savedShop = savedShops.get(id);
    const buyer = [...contacts.values()].find(
      (c) => c.contactId && c.contactId === savedShop?.companyContactId,
    );
    log(
      `  Orders are in the name of: ${buyer ? `${buyer.displayName}${buyer.mayOrder ? "" : ", WHO MAY NOT ORDER"}` : "nobody yet"}`,
    );
    log(
      `  Can take a phone call: ${savedShop?.names.map((n) => n.name).join(", ") || "nobody yet"}`,
    );
    if (!contacts.size) log("  nobody in Shopify");
    for (const [number, { displayName }] of contacts) {
      const person = saved.get(number);
      const role = person?.shopId === id ? person.role : "no role yet";
      log(`  ${number}  ${displayName}: ${role}`);
      if (person?.shopId === id) saved.delete(number);
    }
  }
  for (const { customerId, shopId, role } of saved.values())
    log(
      `NOT A CONTACT ANY MORE: ${customerId}, ${role} at ${shopId}. Remove with: node scripts/m2-people.mjs remove ${customerId}`,
    );
}

if (isMain(import.meta.url)) {
  let connection;
  try {
    connection = await connect();
    await people(connection.gql, connection.db, process.argv.slice(2));
  } catch (error) {
    // Never print a raw error: it can contain database details.
    console.log(
      `\nSTOPPED: ${error instanceof Stop ? error.message : "it could not finish. Details are hidden."}`,
    );
    process.exitCode = 1;
  } finally {
    await connection?.close();
  }
}
