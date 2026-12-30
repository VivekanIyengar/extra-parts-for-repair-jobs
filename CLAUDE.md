@AGENTS.md



# Extra parts for repair jobs

A mechanic finds a second broken part, the car owner says yes, and it becomes a Shopify order.



- Start the app: `shopify app dev`

- Run a test: `node scripts/<name>.mjs`. Some place real orders, so ask me first.

- Money: whole cents, never decimals.

- Data: invented names only. No real people, shops or phone numbers.

- Secrets: never read `.env`. Never print tokens or connection strings.

- Sending to Shopify again: never blindly. First check in Shopify whether the order already exists. "Not found" is not proof.

- A test only counts if: the starting state was checked, and the test fails when the rule it checks is broken. Never fake or skip a test to get a pass.

- Ask me first before: placing orders, changing the store or database, pushing to GitHub, deleting anything, or installing packages. Reading files and offline tests are fine.

