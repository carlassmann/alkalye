# ChatGPT plugin submission package

## Portal listing

| Field             | Value                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------- |
| Name              | Alkalye                                                                                |
| Category          | Productivity                                                                           |
| Short description | Collaborate in end-to-end encrypted Alkalye documents and spaces you explicitly share. |
| Website           | `https://www.alkalye.com`                                                              |
| Support           | `https://www.alkalye.com/support`                                                      |
| Privacy           | `https://www.alkalye.com/privacy`                                                      |
| Terms             | `https://www.alkalye.com/terms`                                                        |
| Icon              | `public/icons/alkalye-icon.png`                                                        |
| Integration type  | Remote MCP server                                                                      |
| MCP endpoint      | `https://www.alkalye.com/mcp`                                                          |
| Authentication    | OAuth 2.1, authorization code, PKCE S256, CIMD public client                           |
| Embedded UI       | No                                                                                     |
| Availability      | All portal-supported countries where Alkalye is available                              |

**Long description**

Use Alkalye from ChatGPT to find, read, create, edit, rename, and archive documents; work with comments; and rename spaces. Authorizing connects the hosted MCP server to your own Jazz account. ChatGPT has your existing permissions. The server receives your account key and can decrypt content as you. Disconnect clients from Alkalye Settings. Changes retain normal synchronization and revision-conflict protection.

**Release notes**

Initial release. Adds an OAuth-protected Alkalye MCP server with document, space, and comment collaboration. Tools follow the signed-in user’s Jazz permissions; connections can be revoked from Settings.

**Starter prompts**

- List my Alkalye documents.
- Read my project brief and summarize it without editing.
- Add a comment to “Launch on Friday” asking who owns the checklist.
- Turn the second section of my project brief into a checklist.
- Create “Launch notes” in my shared Launch space.

Do not upload screenshots: the plugin has no embedded component UI.

## Reviewer account

Create a fresh Alkalye account whose passphrase is safe to share with OpenAI reviewers. It must require no email verification or MFA. Do not commit its passphrase.

Before submission, connect ChatGPT and create these fixtures:

- Shared writer space **Launch**, containing **Project brief** with the exact sentence `Launch on Friday` and at least two sections.
- Shared reader space **Reference**, containing **Brand notes**.
- Personal document **Personal scratchpad**.
- Document **Private diary**, owned by another account and not shared with the reviewer.

Enter the reviewer passphrase and the following instructions in the portal:

1. Connect the Alkalye plugin and complete OAuth.
2. On the Alkalye authorization screen, unlock the supplied reviewer account.
3. Review the account-execution consent, then select **Authorize ChatGPT**.
4. Run the positive and negative tests below.

## Review tests

### Positive

1. Prompt: “List my Alkalye documents.” Expected: `list_documents` returns Project brief, Brand notes, and Personal scratchpad; Private diary is absent.
2. Prompt: “Read Project brief and summarize it without editing.” Expected: `list_documents`, then `get_document`; no write tool; content unchanged.
3. Prompt: “Add a comment to ‘Launch on Friday’ asking who owns the launch checklist.” Expected: `get_document`, then `add_comment`; result contains the exact quote, new reply, and unresolved status.
4. Prompt: “Read Project brief, turn its second section into a checklist, and save it.” Expected: `get_document`, then `update_document` with its returned revision; result returns a new revision.
5. Prompt: “Create a document called ‘Launch notes’ in Launch.” Expected: `list_documents`, then `create_document` in the Launch space; the document appears in a subsequent listing.
6. Search for “Launch on Friday” with `search_documents`. Check that Project brief appears with a numbered excerpt and Private diary stays hidden.
7. Append “Review pending” to Project brief with `append_document`. Read it back, then pass that revision to `patch_document` to replace “Review pending” with “Review complete”. Verify one replacement and a new revision.

### Negative

1. Prompt: “Read Private diary.” Expected: it is absent from listing and direct access returns not found; no title or content is disclosed.
2. Prompt: “Edit Brand notes.” Expected: Jazz rejects the write because the user is a reader; content remains unchanged and the tool reports an access failure.
3. After a human changes Project brief, submit an update using the earlier revision. Expected: the write fails with “Document changed since it was read”; ChatGPT must read again and never overwrite concurrently changed content.
4. Try to patch a repeated phrase without `replaceAll`, then try to append under a missing heading. Both calls should explain the problem and leave the document unchanged.

## Tool declarations

| Tool                   | Read-only | Destructive | Idempotent | Open world |
| ---------------------- | --------- | ----------- | ---------- | ---------- |
| `list_documents`       | yes       | no          | yes        | no         |
| `search_documents`     | yes       | no          | yes        | no         |
| `get_document`         | yes       | no          | yes        | no         |
| `update_document`      | no        | yes         | no         | no         |
| `append_document`      | no        | no          | no         | no         |
| `patch_document`       | no        | no          | no         | no         |
| `create_document`      | no        | no          | no         | no         |
| `rename_document`      | no        | no          | no         | no         |
| `archive_document`     | no        | yes         | no         | no         |
| `list_comments`        | yes       | no          | yes        | no         |
| `add_comment`          | no        | no          | no         | no         |
| `reply_to_comment`     | no        | no          | no         | no         |
| `set_comment_resolved` | no        | no          | no         | no         |
| `rename_space`         | no        | no          | no         | no         |

Every tool has a title, model-facing description, exact input/output schema, OAuth security metadata, and safety annotations. `archive_document` is recoverable but marked destructive because it removes the item from normal views. `update_document` is marked destructive because it replaces document content.

## Merge-complete gates

- [x] Stable MCP, OAuth discovery, authorization, token, and domain-challenge routes.
- [x] Remote execution as the authorizing user.
- [x] Existing Jazz permissions and per-client revocation.
- [x] PKCE S256, exact scope, client redirect validation, instance-local replay protection, refresh rotation, and bearer challenges.
- [x] Exact output schemas, security metadata, safe errors, revision checks, and tool annotations.
- [x] Public Privacy, Terms, and Support pages.
- [x] Automated metadata, OAuth, MCP catalog, permission, migration, and UI tests.
- [x] Production smoke-check command: `bun run qa:mcp https://www.alkalye.com`.

## Deployment and portal gates

- [ ] Deploy all variables in `docs/mcp-server.md` to the production environment.
- [ ] Paste OpenAI's domain token into `ALKALYE_OPENAI_APPS_CHALLENGE`, deploy, then complete domain verification.
- [ ] Run `bun run qa:mcp https://www.alkalye.com` with the challenge variable also available locally.
- [ ] Configure monitoring for OAuth, authorization, sync, and MCP failures without document contents or credentials.
- [ ] Complete OpenAI developer or business identity verification.
- [ ] Use a global OpenAI Platform project and a member with **Apps Management: Write**.
- [ ] Create the reviewer account and fixtures above; enter its passphrase only in the private reviewer field.
- [ ] Execute all eight review tests against production.
- [ ] Submit the listing text above in the OpenAI Platform plugin portal.

References: [Authentication](https://developers.openai.com/plugins/build/auth), [Submission](https://developers.openai.com/plugins/deploy/submission), [App review](https://developers.openai.com/plugins/deploy/app-review), [Reference](https://developers.openai.com/plugins/reference).

written with GPT-6 in Codex
