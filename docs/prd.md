# Try it with one parts store before building more

Vivekan Iyengar, December 2026

**The answer: run a 30-day trial with one parts store and two repair shops, and build only what the trial needs: hosting, and a simple page to enter jobs by hand.** The product is a Shopify app. When a repair shop finds more damage, the car owner gets one clear question, and their yes becomes one order at the parts store.

Three reasons:

1. **The problem costs parts stores sales.** One store manager says they win only 5 or 6 of every 10 extra parts.
2. **The missing step is between the yes and the order.** Links for approval and live stock already exist. The app joins them, and it works on a Shopify development store.
3. **The biggest risk is whether shops will use it.** More code cannot answer that. A trial can.

## 1. The problem costs parts stores sales

A shop agrees a price, takes the car apart and finds something else broken. Now it needs another part and a second yes, while the car is stuck on the lift. The shop loses time, the car owner decides without seeing the problem, and the parts store can lose the sale.

This comes from a handful of conversations in Colorado, with names left out. **It is a signal, not proof.** All numbers are people’s own estimates.

| Who | What they said |
| --- | --- |
| The manager of a parts store | They win 5 or 6 of every 10 extra parts. The rest go to other suppliers, mostly because of delivery time or because the shop never asked |
| A manager at another parts store | Shops buy the extra part elsewhere 35% to 50% of the time |
| Two repair shops | 2 or 3 of their last 10 jobs grew after the quote, mostly from hidden damage |
| A service advisor | Nothing is ordered automatically after a yes. Once or twice a month a yes is forgotten |
| An advisor at a second shop | About half of the yeses come by phone |
| Two parts suppliers | Holding a part without an order went wrong for both |
| Two car owners | Both paid more for damage found during the job. One waited 75 minutes for a written estimate and felt rushed |

## 2. The missing step is between the yes and the order

**What already exists:**

- **Shop software,** such as AutoLeap, Tekmetric and Shopmonkey, can already ask the car owner. The pages I read do not mention that yes placing an order on a store’s own Shopify site.
- **PartsTech** compares live prices and stock from many suppliers. It is the shop’s tool, not the store’s.
- **Approval apps for Shopify** let a buyer’s manager approve an order. There, the one who says yes works for the buyer.

**What the app adds:** one yes, for one part, at one price, becomes one order. The parts store installs it, the repair shop uses it, and the car owner only opens a link.

| It does | It leaves out, on purpose |
| --- | --- |
| Shows the store’s live stock at each location, and the shop’s own price | Writing the first estimate |
| Adds the shop’s markup and labor to a clear new total | Comparing suppliers |
| Sends one link that takes one answer and expires | Replacing the shop’s software |
| Places one normal Shopify order, on the shop’s terms | Real payments and returns, which Shopify handles |
| Sends the answer back to the shop’s software, simulated here | Trucks and fleets |

The parts store never sees the car owner’s price or the shop’s markup. The car owner never sees the shop’s cost.

**What people said changed the design:**

| What I heard | What I did |
| --- | --- |
| **“It auto-orders? No thanks”** | **A new shop starts with an advisor’s check.** The car owner approves the cost, and the advisor confirms the part |
| Half of the yeses come by phone | An advisor can record a phone yes, and it makes the same single order |
| Holding parts goes wrong | The app holds nothing while the car owner decides. It checks stock and price again after the yes |
| One car owner felt rushed | No countdown on the car owner’s page |

**Planned, not built:** a check that the part fits the car, the time left for the next delivery, and a real text message.

## 3. The biggest risk is whether shops will use it

1. **Nobody wants another portal.** The store manager would use it only if it connects to PartsTech or the store’s own system. A service advisor said that a connection to their shop software needs that company’s approval. This could end the idea.
2. **It can win only part of the lost sales.** It helps when the shop never asked this store. It does not make a slow delivery faster.
3. **A yes can still come too late.** One store’s last sensor was sold during a 45-minute approval. The app cannot promise the part.
4. **The stock count can be wrong.** The store manager sees that about once a week, on unusual parts.
5. **Local stores may not use Shopify.** Neither parts manager I spoke to said that they do.

## The trial

One parts store that sells on Shopify, two repair shops, 30 days, and jobs entered by hand. Hosting and the page to enter jobs are not built yet.

| | What I would measure |
| --- | --- |
| **For the store** | Extra parts bought from this store, compared with the month before |
| **For the shop** | Minutes from the yes to the order |
| **Must not get worse** | Parts returned because they did not fit, and car owners who say they felt rushed |
| **Stop if** | Both shops go back to their old way within two weeks, or the store wins no more extra parts than before |

**It should also answer three questions:**

- Would a shop send this link, when its own software already has one?
- Which parts could safely skip the advisor’s check? One advisor suggested routine parts under $300.
- What is it worth? The store manager said a couple of hundred dollars a month, if it adds margin and creates no returns. That is an opinion, not a sale.
