# What can go wrong

The app turns a car owner’s yes into a real order. If something breaks halfway, the shop must never get two parts, no part, or the wrong price **without anyone knowing**. This page shows how the app handles that. Last updated December 30, 2026.

## The idea: a parts counter with one clerk

1. **The slip is written first.** Every request is saved before anything goes to Shopify. If the clerk disappears, the slip is still there.
2. **One slip at a time for each part.** Two shops cannot both be sold the last sensor.
3. **The slip names one draft order.** Only that draft can become the order, however often someone tries.
4. **When unsure, look before doing.** If Shopify’s answer never arrives, the app checks whether an order is there. It does not guess.
5. **If it still cannot tell, it stops and asks a person.** A late order can be fixed with a phone call. Two orders cost someone money.

## The whole path

Green is a good end, amber ends without an order, and red needs a person.

```mermaid
flowchart TD
    link["Car owner opens the link"] --> valid{"Is the link right and still valid?"}
    valid -->|"Wrong or expired"| noanswer["No answer saved"]
    valid -->|"Yes"| tap{"What is the first tap?"}
    tap -->|"No"| declined["Declined, nothing ordered"]
    tap -->|"Yes, any later tap is ignored"| check{"Does an advisor check first?"}
    check -->|"Yes, and they stop it"| declined
    check -->|"Yes, and they order it"| line["Wait in line for this part"]
    check -->|"No, order at once"| line
    line --> stock1{"In stock?"}
    stock1 -->|"No"| soldout["Sold out, nothing ordered"]
    stock1 -->|"Yes"| draft["Make the draft and save its number"]
    draft --> stock2{"Price right and still in stock?"}
    stock2 -->|"Sold out"| soldout
    stock2 -->|"Something is wrong"| failed["Stopped, nothing ordered"]
    stock2 -->|"Yes"| note["Save: about to order"]
    note --> order["Ask Shopify to turn the draft into an order"]
    order --> answer{"What did Shopify say?"}
    answer -->|"Order made"| place{"At the right location?"}
    answer -->|"Refused"| failed
    answer -->|"No answer, or the server crashed"| look{"Open the draft. Is an order there?"}
    look -->|"Yes"| place
    look -->|"No, after a minute"| again["Try the same draft once more"]
    again --> look2{"Is an order there now?"}
    look2 -->|"Yes"| place
    look2 -->|"Still not clear"| person["Needs a person, part is held"]
    place -->|"Yes"| done["Done, one order"]
    place -->|"No"| move{"Does the right location have stock?"}
    move -->|"Yes"| moved["Move the order"] --> done
    move -->|"No, a website customer took it"| person

    classDef good fill:#d7f0dc,stroke:#2e7d32,color:#12351a
    classDef stop fill:#fdeec8,stroke:#b7791f,color:#4a3207
    classDef bad fill:#f9d7d5,stroke:#b3261e,color:#4d100c
    class done good
    class noanswer,declined,soldout,failed stop
    class person bad
```

## The cases that matter most

“Development store” means seen on a Shopify development store, not in a real shop. “Automatic test” means a stand-in for Shopify, which cannot prove how Shopify itself behaves.

| What goes wrong | What happens | Seen on |
| --- | --- | --- |
| Two people say yes at the same moment | One order | Development store |
| The app crashes before or after placing the order | Another program finds the slip and finishes. Still one order | Development store |
| Shopify’s answer is lost | The app looks for the order before doing anything else | Development store |
| Two requests want the last part | One is ordered. The other is told it is sold out | Development store |
| A website customer buys the last part first | Nothing is ordered, and the shop is told why | Development store |
| Shopify sends the order to the wrong location | The app moves it | Development store |
| The price changed after the yes | Nothing is ordered, and the shop is told why | Automatic test |
| A messaging app opens the link to preview it | Nothing. Only a tap is an answer | Development database |
| The advisor withdraws the link while the car owner taps yes | The first one counts | Automatic test |
| The same message from the shop’s software arrives twice | One job | Simulated shop software |

## What is still open

- **An order takes about 40 seconds,** because the app waits to be sure that the stock is settled. After a crash it takes one to two minutes.
- **A part that needs a person is held** until someone releases it, and today that takes a command and not a button.
- **A car owner cannot change their yes on the page.** They have to call the shop.
- **Logins on an iPhone may end early.** One did, and I do not know why. The app then asks the person to log in again.
- **Nothing here has run in a real shop,** with real stock and real mistakes.
