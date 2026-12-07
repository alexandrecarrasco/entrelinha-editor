# Log in with Microsoft Entra ID

This guide connects entrelinha to your organisation's Microsoft Entra ID (formerly Azure
Active Directory), step by step. When you finish, anyone with an account in your tenant
can log in to entrelinha with their work account. There are no user lists or roles to set
up in entrelinha: each person's account is created the first time they log in, and access
to each document is still given by sharing it.

It takes about fifteen minutes.

## What you need

- **Permission to register an application** in your tenant. Ordinary users can do this
  unless your administrator has turned it off; otherwise you need the *Application
  Developer* role, or ask an administrator to do steps 2 and 3 for you.
- **The address people will type to open entrelinha**, for example
  `https://docs.example.org`. Entra only sends people back to an `https` address, with
  one exception: `http://localhost`, which only works on the machine running entrelinha.
  Decide this address first, because Entra needs it in step 2. See
  [Serving entrelinha over HTTPS](#serving-entrelinha-over-https) if you don't have it yet.
- **entrelinha installed** with Docker Compose, as in the README's
  [Configuration](../README.md#configuration) section.

In the steps below, replace `https://docs.example.org` with your own address.

## 1. Open the Entra admin center

Go to <https://entra.microsoft.com> and log in with an account in the tenant that people
will log in with.

## 2. Register the application

1. In the left menu, open **Identity > Applications > App registrations**, then click
   **New registration**.
2. Fill in the form:
   - **Name**: `entrelinha`. People see this name on Microsoft's login page.
   - **Supported account types**: *Accounts in this organizational directory only*.
     This is what limits logins to your tenant.
   - **Redirect URI**: choose **Web** in the list, and type your address followed by
     `/api/auth/callback`:

     ```
     https://docs.example.org/api/auth/callback
     ```

     The address must match exactly what people type, including `https` and any port.
     Don't add a slash at the end.
3. Click **Register**.

The application's **Overview** page opens. Copy two values from it and keep them for
step 4:

- **Application (client) ID**
- **Directory (tenant) ID**

## 3. Create a client secret

The secret is the password entrelinha uses to talk to Entra.

1. In the application's menu, open **Certificates & secrets > Client secrets** and click
   **New client secret**.
2. Give it a description (for example `entrelinha server`), choose when it expires, and
   click **Add**.
3. Copy the text in the **Value** column now: Entra shows it only once.
   Copy the **Value**, not the *Secret ID*.

Write down the expiry date. When the secret expires, nobody can log in until you create a
new one and repeat step 4 with it.

You don't need to change anything else in Entra: no API permissions, no token
configuration, no optional claims.

## 4. Configure entrelinha

Open the `.env` file next to `docker-compose.yml` (create it if it doesn't exist) and add:

```sh
PUBLIC_URL=https://docs.example.org
ENTRA_TENANT_ID=<Directory (tenant) ID from step 2>
ENTRA_CLIENT_ID=<Application (client) ID from step 2>
ENTRA_CLIENT_SECRET=<secret Value from step 3>
```

- `PUBLIC_URL` is the address from step 2, without `/api/auth/callback`.
- `ENTRA_TENANT_ID` must be the ID (a code like `11111111-2222-3333-4444-555555555555`),
  not the tenant's name or domain.

The `.env` file now holds a secret: don't commit it, and don't share it.

Then apply the configuration:

```sh
docker compose up -d
```

## 5. Check that it works

1. Open `https://docs.example.org` and click **Log in**.
2. Microsoft's login page opens. Log in with an account from your tenant.
3. The first time, Microsoft may ask you to accept the permissions entrelinha requests
   (your name and email address). Accept.
4. You arrive at your list of documents.

If this fails, see [When something goes wrong](#when-something-goes-wrong).

## Afterwards

**Tidy up the test login.** entrelinha no longer uses the test provider (Dex) or its
accounts (alice, bob and carol). You can delete the `dex` service and its `configs` block
from `docker-compose.yml`. The welcome document that each person gets on first login
describes those test accounts, so you may want to turn it off with
`WELCOME_DOCUMENT=false` in `.env`.

**Accounts are new.** Accounts belong to their login provider: people logging in through
Entra get new accounts, and documents created with the test accounts are not visible to
them.

**Sharing.** In a document's **Share** dialog, type a colleague's name or address and
pick them from the list, or type their full email address. Someone who has never logged
in to entrelinha can be added too: they show as *Invited*, and get the document at their
first login. Without the optional step below, the list only suggests people who have
already logged in.

**Letting in only some people.** By default the whole tenant can log in. To limit it, open
**Identity > Applications > Enterprise applications**, select `entrelinha`, open
**Properties**, set **Assignment required?** to **Yes** and save, then add the people or
groups allowed under **Users and groups**. Nothing changes in entrelinha.

**Removing someone's access.** Blocking or deleting an account in Entra stops new logins.
An entrelinha session that is already open stays valid until it ends: 30 days after
login, or the number you set as `SESSION_DAYS` in `.env`.

**Renewing the secret.** Before the secret expires, create a new one (step 3), put its
value in `ENTRA_CLIENT_SECRET`, run `docker compose up -d`, and then delete the old
secret in Entra.

## Optional: pick anyone in the organisation

With one more permission, the Share dialog suggests every person in your directory by
name, not only those who have already logged in. It lets entrelinha read the names and
addresses of the accounts in your tenant, and nothing else.

1. In the Entra admin center, open your app registration and go to **API permissions >
   Add a permission > Microsoft Graph > Application permissions**.
2. Search for `User.ReadBasic.All`, tick it, and click **Add permissions**.
   Choose *Application* permissions, not *Delegated*.
3. Click **Grant admin consent for <your organisation>** and confirm. This needs an
   administrator. The permission's status must show *Granted*.

Nothing changes in `.env`, and there is nothing to restart: the next search in a Share
dialog uses the directory. If the permission is missing or is taken away later, sharing
keeps working with the people who have logged in, and by full email address.

## Serving entrelinha over HTTPS

entrelinha itself serves plain `http`. For an `https` address, put a reverse proxy in front
of it that holds the certificate and forwards requests, WebSockets included, to
entrelinha's port. For example, with [Caddy](https://caddyserver.com) on the same
machine, entrelinha on its default port 8080, and a name that points at this machine and
is reachable from the internet (Caddy then gets the certificate by itself):

```
docs.example.org {
    reverse_proxy 127.0.0.1:8080
}
```

Any other reverse proxy works too (nginx, Traefik, your organisation's load balancer) as
long as it forwards WebSocket connections on `/api/ws`. Whatever you use, `PUBLIC_URL`
and the redirect URI in Entra must both be the `https` address people type.

## When something goes wrong

To see entrelinha's own errors, run `docker compose logs app`.

| What you see | Cause | Fix |
| --- | --- | --- |
| entrelinha doesn't start; the log says `ENTRA_TENANT_ID must be the tenant's ID` | The tenant's name or domain was used | Use the **Directory (tenant) ID** from the application's Overview page |
| entrelinha doesn't start; the log says `ENTRA_TENANT_ID needs ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET` | A value is missing from `.env` | Add the missing line and run `docker compose up -d` |
| Microsoft shows **AADSTS50011** (redirect URI mismatch) | The redirect URI in Entra is not `PUBLIC_URL` + `/api/auth/callback` | Make them identical, including `https`, port, and no slash at the end |
| Microsoft shows **AADSTS7000215** (invalid client secret) | The *Secret ID* was copied instead of the *Value*, or the secret expired | Create a new secret and copy its **Value** |
| Microsoft shows **AADSTS700016** (application not found) | `ENTRA_CLIENT_ID` or `ENTRA_TENANT_ID` is wrong, or the person logs in with an account from another tenant | Check both IDs on the Overview page; log in with an account from your tenant |
| Microsoft shows **AADSTS50105** | *Assignment required* is on and this person isn't assigned | Add them under **Users and groups**, or turn assignment off |
| Microsoft says the app **needs admin approval** | Your tenant doesn't let users consent to applications | An administrator opens **API permissions** in the app registration and clicks **Grant admin consent** |
| entrelinha's first page says **Login took too long** | More than 10 minutes passed on Microsoft's page, or the browser blocked cookies | Try again |
| entrelinha's first page says **Login was cancelled, or your account is not allowed** | The person cancelled on Microsoft's page, or Entra refused them | Try again; if Entra refused, see the AADSTS rows above |
| entrelinha's first page says **Login did not work** | Anything else: a wrong or expired secret, or Entra unreachable from the server | Run `docker compose logs app` and look for `login failed` |
| Logging in works, but documents don't load or don't save | The browser's address isn't exactly `PUBLIC_URL`, so live connections are refused | Open entrelinha at the `PUBLIC_URL` address, or correct `PUBLIC_URL`; check the proxy forwards WebSockets |
| Sharing doesn't suggest a colleague by name | They haven't logged in yet, and the directory permission isn't granted | Type their full email address, or do [the optional step](#optional-pick-anyone-in-the-organisation). `docker compose logs app` shows `directory search failed` when the permission is the problem |
