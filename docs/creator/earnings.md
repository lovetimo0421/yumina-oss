---
title: "Earnings and payouts"
description: "Creator Hub shows how your worlds do and holds your Yume earnings. You keep 80% of tips, earnings are held 7 days, and they cash out at 60 cents per 100 Yume from $10, once a month, to PayPal or Stripe."
---

# Earnings and payouts

**Creator Hub**, from your profile, shows how your worlds are doing and holds what players pay you. It has four tabs: **Overview**, **Worlds**, **Club** and **Earnings**. The club tab is covered in [Clubs](./clubs.md).

## Overview

The **To do** cards at the top appear when something needs you: a click rate below three quarters of the site average with 200 or more impressions, a jump of 20 or more new players that is also 30% up on last week, or edits that have sat unpublished for 3 days.

**Growth** shows **Plays**, **Hours played**, **Favorites** and **Comments** over 7 days, 28 days, 90 days or 1 year, each against the period before. Plays count playthroughs other people started.

## Worlds

Pick a card to see its funnel. The funnel compares the last 7 days with the 7 before, never calendar weeks, and never counts your own plays on your own cards. Each rate is shown against the site average: green above it, yellow slightly below, red well below.

| Rate | How it is counted |
|---|---|
| Click rate | Discover clicks ÷ Discover impressions. An impression counts only when the card was at least half visible for half a second |
| Conversion | Plays started from Discover ÷ Discover clicks |
| Quality rate | Share of all plays that lasted 5 minutes or more |
| Return rate | Share of last week's players who came back this week. Continuing an old save counts |

"Not enough data" means the card has not reached the minimum yet: 200 impressions for click rate, 20 clicks for conversion, 20 plays for quality, 30 players last week for return rate.

**How far players get** sits under the funnel once the card has 10 playthroughs. Of the playthroughs started in the last 30 days that sent a first message, it shows the share that reached turn 3, 5, 10, 20, 50 and 100. Branches are left out.

Opening your own card from Discover or a notification shows its **Activity** as well, the same numbers Library shows you: unique players, average and total playtime, next to the public counts. Other players see only the public counts.

## Earnings

Your earnings are counted in Yume.

| Source | What reaches you |
|---|---|
| Tips | 80% of the Yume the player sends |
| Club subscriptions | 80% of the charge after card fees and tax, as the Yume that pay out those dollars |

Each earning is held 7 days, then counts as **Ready to withdraw**. Ready earnings can be cashed out or spent on Yumina: when you tip someone or buy mushies and your own Yume run short, ready earnings cover the rest at full worth. Bought Yume never pay out; only earnings do.

Cashed out, earned Yume pay 60 cents for every 100. On a 300 Yume tip you receive 240 Yume, which pay out $1.44.

### Payout method

The **Payout method** block on the **Earnings** tab holds where your money goes:

- **Add PayPal** and save your PayPal email. PayPal payouts are sent by hand, usually within a few days.
- **Connect Stripe**, pick the country you live in and finish Stripe's identity and bank checks. Stripe pays out to the US, the UK, the EU and EEA, Canada and Switzerland, and the country cannot be changed once the account is active. Once it shows **Verified**, payouts go there automatically. Change the bank account in **Manage**.

### Request a payout

Click **Request a payout**, choose PayPal or Stripe, and confirm. Payouts start at $10 (1,667 Yume), and you can request one a month. Some Stripe payouts are checked before they are sent. If Stripe can't take one, the Yume come back to your earnings.

A dollar balance from the old card tips was moved into your Yume earnings at the same payout value. Anything left in dollars shows in a smaller block below and is paid to your Stripe account as before, from $10.

### Mushie gifts

Players can gift you mushies once your worlds together have 10 downloads and 100 messages. Gifts carry no fee and no hold, and go straight into your mushie wallet.

## Worlds that cover the screen

The play header has the Support button players use to tip you. A world with a fullscreen interface covers that header, so unless the world offers its own way in, players cannot tip you at all. Have your interface call `api.openSupport()` from somewhere calm, like a corner of the title or pause screen. It opens the same window, credited to this world, and you never handle payments yourself. Keep it small. A support prompt shown mid-scene, or right after a player loses, converts worse than one sitting quietly on a menu. Details in the [API reference](./advanced/08-api-reference).

## Related

- [Publishing](./publishing.md)
- [Clubs](./clubs.md)
- [Supporting creators](../guide/supporting-creators.md), what your supporters see
