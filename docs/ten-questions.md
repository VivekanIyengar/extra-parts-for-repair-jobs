# Ten risky questions, answered before building

Before building the app, I listed what could kill the idea and tested it on a Shopify development store. **All ten were answered, and the answers changed the design.** Tested on December 24 to 26, 2026.

| # | Question | Answer |
| --- | --- | --- |
| 1 | Can the app place a B2B order with nobody signed in, at the shop’s price and terms? | **Yes, if the app adds the terms.** Order #1001, at 35.00 instead of 45.00 |
| 2 | Does the stock come from the chosen location? | **Yes,** once the store is set up correctly |
| 3 | Is the last part sold only once? | **Only if the app reserves first, then checks,** and orders one at a time |
| 4 | Does the app know which customer is logged in? | **Yes.** Still right after 39 hours in one browser |
| 5 | Do two yeses, a crash or a lost reply still make one order? | **Yes.** Five runs on the development store |
| 6 | Does the car owner’s page open on a phone without a login? | **Yes,** on an iPhone on mobile data |
| 7 | Can the parts counter see which car the part is for? | **Yes,** once the app also writes it in the order’s note |
| 8 | Does the app stay connected when its access expires? | **Yes,** also when two programs renew at the same moment |
| 9 | Does Shopify’s template run with the tools I chose? | **Yes,** after two changes |
| 10 | Does the same message from the shop, sent twice, make one job? | **Yes** |

## What surprised me

1. **Shopify did not add the payment terms.** Its help page says that a draft order takes the company’s prices and terms. Through the API the price came, but the 30-day terms did not. Without this test, every order would have gone out with no terms.
2. **A “Shopify problem” was my own setup.** Shopify kept sending orders to a location with no stock. The cause was two missing settings for the other location. I had first written it down as Shopify’s behavior, and had to correct that.
3. **A reservation alone does not protect the last part.** Two orders each reserved it, and both went through.
4. **A test can pass for the wrong reason.** One passed twice because the starting stock was wrong. After that, every test had to check its starting point first.

## The last part, in detail

| Protection | Orders made for one part |
| --- | --- |
| None | 2 |
| A reservation on each order | 2 |
| One order at a time | 1 |

That was enough against other shops, but not against a customer on the website. When the app was frozen at the worst moment, the part was still sold twice. So now the app reserves the part, looks at where the reservation landed, and only then decides. With that change, the part was sold once in both directions, tried once each.

## What I would do differently

Draw all the possible combinations first. That picture now exists, in [what can go wrong](failures.md).
