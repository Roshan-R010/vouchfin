# Vouch

Vouch is a lending-management app that many money lenders can use from one website.

It started as the private finance app for one family lending business (Ayyappan, at priyamfin.in). That app tracks loans, post-dated cheques, installments, receipts, partner shares and cash. Vouch turns the same system into a product other lenders can sign up for and use.

## The idea

1. A lender opens the Vouch website and signs in with Google.
2. They pay for a subscription.
3. They set up their business: name, owner, the managers they lend through, and which loan types they use. They can change these settings any day.
4. Then they start adding loans.

## Decisions so far

- **One website and one domain for every lender.** The login decides whose data a person sees. Each lender's data stays completely separate from every other lender's. Per-lender subdomains (`name.vouch...`) are optional, later.
- **Loan types are built in code, not by lenders.** Today they are Solo, Joint, and Through (their stake only / a pool they manage). When a lender asks for a new type, it gets coded once and becomes an on/off switch for every lender. New types start switched off.
- **Switching a type off hides it for new loans only.** Existing loans keep working and stay in every report.
- **Settings changes apply going forward.** They never rewrite past loans or past reports.
- **Lenders do not define their own rules or formulas.**
- **Hosting:** Supabase Pro (Postgres, Mumbai region).
- **The original app (priyamfin.in) stays separate for now.** It is not moved onto Vouch.

## Still open

- The final list of lender settings (business details, Through managers, loan types on/off, maybe a logo on PDFs).
- How lenders pay: a fixed monthly fee, or based on loans or users.
- Whether priyamfin.in later runs this same code as a single-lender setup, so there is only one codebase.
- Automated off-Supabase backups (cron + S3 + an alert) were discussed and parked.

## Rules carried over from the original app

All amounts are integer paise. Money writes run in serializable transactions, are idempotent and are audited. "Whose money" (the business owner) and "who clicked" (the actor) are never mixed. See `CLAUDE.md` from the original app for the full architecture and business rules.
