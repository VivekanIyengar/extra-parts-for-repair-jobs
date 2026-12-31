# Extra parts for repair jobs

**When a repair shop finds more damage, the car owner gets one clear question. Their yes becomes one order at the parts store, once the shop has checked the part.** It is a working Shopify app, tried on a development store. No real shop uses it yet.

**[Try it on your phone or computer](https://vivekaniyengar.github.io/extra-parts-for-repair-jobs/):** a short demo with invented data. No login, and no order is placed.

https://github.com/user-attachments/assets/9a3f2dc1-9230-441f-b8e7-08982032fbf0

**Video, 2 minutes 17 seconds, with captions:** from my brake repair to the order in Shopify. In this recording the shop orders at once, without the advisor’s check. It is cut for length, and private details are covered.

## Why I built it

In December 2026 I took my car in for brake pads. The shop called: the rotors should be replaced too, but they had no price yet. Later they called again, with a price. After more than an hour I said, “Do what you need to. Just give me my car back.”

That was a yes, but not a real decision. I had not seen the problem, and I had stopped asking what it cost.

## Then a parts store said no

I built it so that a yes could order the part right away. Then I described it to the manager of a local parts store:

> “Wait, so my customer says yes and it auto-orders? No thanks.”

If the car owner approves a wrong part, it comes back to the counter. So I changed the starting setting: **the car owner approves the cost, an advisor confirms the part, and then it becomes an order.** The shop owner can still choose to order at once.

The manager also named the biggest obstacle: no new portal unless it connects to PartsTech or the store’s own system. The app connects to neither. [What people told me, and what it changed](docs/prd.md)

## What it does

<img src="docs/images/car-owner-page.png" alt="The car owner’s page: a photo of a torn sensor cable, a short note, the prices, the new total of $571.00, and the buttons Yes, replace it and No, leave it" width="260" align="right">

1. **The mechanic picks the part,** at the price their shop pays, and adds a photo, a reason and the labor.
2. **The car owner gets one link** with the photo, the reason and the new total. No app and no login.
3. **They tap yes or no.**
4. **An advisor confirms the part,** and it becomes an order in the parts store’s Shopify, at the shop’s price and payment terms.
5. **The shop’s software gets the answer back,** and nobody types it again.

Links for approving repairs are not new. What this adds is what comes after the yes.

<br clear="right">

<img src="docs/images/how-it-works.png" alt="One extra part, three sides, one order. The parts store shows parts, stock and the shop’s price. The mechanic picks the part and adds labor, a photo and a reason. The car owner sees the new total and taps yes. The advisor confirms the part. The parts store gets one order." width="800">

## Two things I tested before building

- **Shopify gave the order the right price, but not the payment terms.** Now the app adds them.
- **Reserving the last part did not protect it.** Two reservations both became orders. Now the app reserves, checks, and orders each part one at a time.

These came from [ten risky questions](docs/ten-questions.md), answered on a Shopify development store. The hardest rule: **one yes can never make two orders**, even after a double tap or a crash. [What can go wrong](docs/failures.md)

## The bigger idea

**The one who orders is not always the one who decides.** The shop orders, but only the car owner can say yes. A contractor who opens a wall and finds rot may have the same problem. Only car repair is built. The rest is an idea I have not tested.

## What I would do next

Build only what a trial needs, then find out if shops use it: one parts store, two repair shops, 30 days, and jobs entered by hand. I would stop if both shops go back to their old way within two weeks, or if the store wins no more extra parts than before.

Still missing: a check that the part fits the car, hosting, a page to enter jobs by hand, and a real connection to shop software, which is simulated here.

## How I worked

I chose the problem, the scope, the rules and what to leave out, and I tried it on the development store. Claude, an AI assistant, wrote the code and the tests, and helped me write these pages.

<details>
<summary><b>For developers</b></summary>

- `app` is the app, `prisma` the database, and `scripts` the tests, the simulated shop software and the setup of the demo store.
- More than 300 automatic tests. More than 400 rules in the code were also broken on purpose, one at a time, and a test had to notice each one.
- This copy is not connected to any store or database. To run it, you need your own Shopify app, a development store and a PostgreSQL database. Fill in `shopify.app.toml` and `app/dev-database.server.mjs`. The ID numbers in `scripts/b2b-order-test.mjs` are made up.
- The app started from Shopify’s app template. [Its license](LICENSE-shopify-template.md) covers those parts.

</details>

All shops, stores, cars, people, prices and stock in the app and its pictures are invented.
