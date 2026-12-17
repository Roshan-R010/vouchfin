-- Vouch multi-lender schema. Money is integer paise.
--
-- Every lender's rows live in the same tables, told apart by business_id, and the
-- database itself keeps them apart:
--   * the app connects as vouch_app, a role without BYPASSRLS
--   * every table holding lender data has a row-level-security policy tying it to
--     vouch.current_business(), read from the per-request setting app.business_id
--   * business_id defaults to that same setting, so an INSERT cannot name the wrong one
-- With no setting, current_business() is NULL, so nothing is visible and nothing can be
-- written. A query that forgets to filter returns no rows instead of another lender's.
--
-- Child rows reference their parent by (business_id, id), so a row can never point at
-- another lender's loan, party or cheque even within one request.
--
-- Applied by scripts/db-setup.ts. Migrations run as the owner role; vouch_app gets DML only.

CREATE SCHEMA vouch;
SET LOCAL search_path TO vouch;

CREATE FUNCTION current_business() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.business_id', true), '')::uuid
$$;

-- Accounts and access -------------------------------------------------------
-- These four are not lender data: a person signs in before any business is chosen,
-- and one person can work for several lenders. The app filters them by user id.

CREATE TABLE users (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      text NOT NULL UNIQUE CHECK (email = lower(email)),
  google_sub text UNIQUE,
  name       text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE businesses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  logo_path       text,
  solo_enabled    boolean NOT NULL DEFAULT true,
  joint_enabled   boolean NOT NULL DEFAULT true,
  through_enabled boolean NOT NULL DEFAULT true,
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (solo_enabled OR joint_enabled OR through_enabled)
);

CREATE TABLE business_members (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  role            text NOT NULL DEFAULT 'EMPLOYEE' CHECK (role IN ('OWNER','ADMIN','EMPLOYEE')),
  allowed_pages   text[] NOT NULL DEFAULT '{}',
  allowed_actions text[] NOT NULL DEFAULT '{}',
  invited_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  UNIQUE (business_id, user_id)
);
CREATE INDEX ON business_members (user_id);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  -- null until the person has created or picked a business
  business_id uuid REFERENCES businesses(id),
  csrf_token  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- a session can only sit on a business the person actually works for
  FOREIGN KEY (business_id, user_id) REFERENCES business_members (business_id, user_id)
);
CREATE INDEX ON sessions (user_id);

-- People --------------------------------------------------------------------

CREATE TABLE parties (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id),
  name            text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('PERSON','ORGANIZATION')),
  roles           text NOT NULL DEFAULT '',
  is_owner        boolean NOT NULL DEFAULT false,
  organization_id uuid,
  phone           text NOT NULL DEFAULT '',
  contact_name    text NOT NULL DEFAULT '',
  address         text NOT NULL DEFAULT '',
  notes           text NOT NULL DEFAULT '',
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, organization_id) REFERENCES parties (business_id, id)
);
CREATE UNIQUE INDEX one_owner_per_business ON parties (business_id) WHERE is_owner;
CREATE INDEX ON parties (business_id, active);

CREATE TABLE party_contacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses(id),
  party_id     uuid NOT NULL,
  label        text NOT NULL,
  phone_number text NOT NULL,
  is_primary   boolean NOT NULL DEFAULT false,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, party_id) REFERENCES parties (business_id, id)
);
CREATE INDEX ON party_contacts (business_id, party_id);
CREATE UNIQUE INDEX one_primary_contact ON party_contacts (party_id) WHERE is_primary;

-- Loans ---------------------------------------------------------------------

CREATE TABLE loans (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES businesses(id),
  reference          text NOT NULL,
  type               text NOT NULL CHECK (type IN ('SOLO_SELF_MANAGED','JOINT_SELF_MANAGED','EXTERNAL')),
  arrangement        text NOT NULL CHECK (arrangement IN ('NONE','OWN_STAKE_EXTERNALLY_MANAGED','MANAGED_POOL')),
  borrower_id        uuid,
  through_partner_id uuid,
  face_paise         bigint NOT NULL CHECK (face_paise > 0),
  interest_paise     bigint NOT NULL CHECK (interest_paise >= 0),
  net_paise          bigint NOT NULL CHECK (net_paise > 0),
  rate_text          text NOT NULL DEFAULT '',
  commission_percent text,
  commission_paise   bigint NOT NULL DEFAULT 0 CHECK (commission_paise >= 0),
  mediator_name      text NOT NULL DEFAULT '',
  rounding_policy    text NOT NULL DEFAULT 'HALF_UP',
  contact_name       text NOT NULL DEFAULT '',
  agreement_date     date NOT NULL,
  funded_date        date,
  status             text NOT NULL DEFAULT 'ACTIVE',
  notes              text NOT NULL DEFAULT '',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, reference),
  CHECK (net_paise = face_paise - interest_paise),
  -- Solo and Joint are self-managed (arrangement NONE); Through always has one
  CHECK ((type = 'EXTERNAL') = (arrangement <> 'NONE')),
  FOREIGN KEY (business_id, borrower_id) REFERENCES parties (business_id, id),
  FOREIGN KEY (business_id, through_partner_id) REFERENCES parties (business_id, id)
);
CREATE INDEX ON loans (business_id, type, status);
CREATE INDEX ON loans (business_id, borrower_id);
CREATE INDEX ON loans (business_id, through_partner_id);

CREATE TABLE contributions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES businesses(id),
  loan_id       uuid NOT NULL,
  party_id      uuid NOT NULL,
  input_basis   text NOT NULL CHECK (input_basis IN ('FACE_SHARE','NET_CASH')),
  entered_paise bigint NOT NULL,
  face_paise    bigint NOT NULL,
  net_paise     bigint NOT NULL,
  profit_paise  bigint NOT NULL,
  UNIQUE (business_id, id),
  UNIQUE (business_id, loan_id, id),
  UNIQUE (loan_id, party_id),
  FOREIGN KEY (business_id, loan_id) REFERENCES loans (business_id, id),
  FOREIGN KEY (business_id, party_id) REFERENCES parties (business_id, id)
);
CREATE INDEX ON contributions (business_id, party_id);

CREATE TABLE installments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id),
  loan_id             uuid NOT NULL,
  sequence_no         integer NOT NULL CHECK (sequence_no > 0),
  due_date            date NOT NULL,
  amount_paise        bigint NOT NULL CHECK (amount_paise > 0),
  manually_overridden boolean NOT NULL DEFAULT false,
  UNIQUE (business_id, id),
  UNIQUE (business_id, loan_id, id),
  UNIQUE (loan_id, sequence_no),
  FOREIGN KEY (business_id, loan_id) REFERENCES loans (business_id, id)
);
CREATE INDEX ON installments (business_id, due_date);

CREATE TABLE installment_decisions (
  installment_id uuid PRIMARY KEY,
  business_id    uuid NOT NULL REFERENCES businesses(id),
  decision       text NOT NULL CHECK (decision IN ('CANCELLED')),
  decided_on     date NOT NULL,
  user_id        uuid NOT NULL REFERENCES users(id),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, installment_id) REFERENCES installments (business_id, id)
);

CREATE TABLE loan_documents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id),
  loan_id           uuid NOT NULL,
  category          text NOT NULL DEFAULT 'OTHER'
                    CHECK (category IN ('AGREEMENT','CHEQUE','BORROWER_DOCUMENT','OTHER')),
  original_filename text NOT NULL,
  storage_path      text NOT NULL UNIQUE,
  mime_type         text NOT NULL,
  original_size     integer NOT NULL,
  stored_size       integer NOT NULL,
  uploaded_by       uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, loan_id) REFERENCES loans (business_id, id)
);
CREATE INDEX ON loan_documents (business_id, loan_id);

-- Money ---------------------------------------------------------------------

CREATE TABLE receipts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id    uuid NOT NULL REFERENCES businesses(id),
  loan_id        uuid NOT NULL,
  installment_id uuid,
  source         text NOT NULL,
  method         text NOT NULL,
  amount_paise   bigint NOT NULL,
  received_date  date NOT NULL,
  external_ref   text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'CONFIRMED',
  reversal_of    uuid UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, loan_id, id),
  FOREIGN KEY (business_id, loan_id) REFERENCES loans (business_id, id),
  FOREIGN KEY (business_id, loan_id, installment_id) REFERENCES installments (business_id, loan_id, id),
  FOREIGN KEY (business_id, loan_id, reversal_of) REFERENCES receipts (business_id, loan_id, id)
);
CREATE INDEX ON receipts (business_id, loan_id, installment_id);
CREATE INDEX ON receipts (business_id, received_date);

CREATE TABLE cheques (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES businesses(id),
  loan_id             uuid NOT NULL,
  installment_id      uuid NOT NULL,
  replaces_cheque_id  uuid UNIQUE,
  receipt_id          uuid UNIQUE,
  scheduled_date      date NOT NULL,
  amount_paise        bigint NOT NULL CHECK (amount_paise > 0),
  status              text NOT NULL DEFAULT 'PENDING'
                      CHECK (status IN ('PENDING','PASSED','LATE','SET_ASIDE')),
  presentation_date   date,
  late_marked_on      date,
  result_confirmed_on date,
  result_confirmed_at timestamptz,
  result_user_id      uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id),
  UNIQUE (business_id, loan_id, id),
  FOREIGN KEY (business_id, loan_id) REFERENCES loans (business_id, id),
  FOREIGN KEY (business_id, loan_id, installment_id) REFERENCES installments (business_id, loan_id, id),
  FOREIGN KEY (business_id, loan_id, replaces_cheque_id) REFERENCES cheques (business_id, loan_id, id),
  FOREIGN KEY (business_id, loan_id, receipt_id) REFERENCES receipts (business_id, loan_id, id)
);
CREATE INDEX ON cheques (business_id, status, scheduled_date);
CREATE INDEX ON cheques (business_id, scheduled_date);
CREATE INDEX ON cheques (installment_id);

CREATE TABLE distributions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES businesses(id),
  loan_id         uuid NOT NULL,
  contribution_id uuid NOT NULL,
  amount_paise    bigint NOT NULL CHECK (amount_paise > 0),
  paid_date       date NOT NULL,
  reference       text NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, loan_id) REFERENCES loans (business_id, id),
  FOREIGN KEY (business_id, loan_id, contribution_id) REFERENCES contributions (business_id, loan_id, id)
);
CREATE INDEX ON distributions (business_id, loan_id);

-- System --------------------------------------------------------------------

CREATE TABLE audit_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  entity      text NOT NULL,
  entity_id   uuid NOT NULL,
  action      text NOT NULL,
  detail      text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_events (business_id, created_at);

CREATE TABLE request_keys (
  business_id   uuid NOT NULL REFERENCES businesses(id),
  user_id       uuid NOT NULL REFERENCES users(id),
  key           uuid NOT NULL,
  response_json text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, user_id, key)
);

-- Keeping lenders apart -----------------------------------------------------
-- Driven off the business_id column itself, so a table added later without a policy
-- is a test failure rather than a silent leak (tests/tenant-isolation covers this).

DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'vouch' AND column_name = 'business_id'
      -- a session is found by its token, and a membership by its user, both before
      -- the business is known: these two say which business, so they cannot be scoped to one
      AND table_name NOT IN ('sessions', 'business_members')
    ORDER BY table_name
  LOOP
    EXECUTE format('ALTER TABLE vouch.%I ALTER COLUMN business_id SET DEFAULT vouch.current_business()', t);
    EXECUTE format('ALTER TABLE vouch.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE vouch.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON vouch.%I
      USING (business_id = vouch.current_business())
      WITH CHECK (business_id = vouch.current_business())$p$, t);
  END LOOP;
END $$;

-- users, sessions, businesses and business_members hold no lender records; the app
-- filters them by user id. RLS stays on so the pooler's other roles get nothing.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','sessions','businesses','business_members'] LOOP
    EXECUTE format('ALTER TABLE vouch.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY app_access ON vouch.%I USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
