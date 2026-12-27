# Changelog

## 0.1.9 - unpublished candidate

Confirm the mail provider's receipt before reporting success. Preserve the form
and warn about possible delivery when confirmation is missing. Keep the same
delivery identity after undo or autofill and retain pending edits made without
an input event. Reject whitespace-only sender, recipient and provider bindings.
Reconcile saved drafts on history navigation. Warn when another tab has changed
the saved copy or storage is unavailable, including during a pending submission.
Clear a confirmed, unchanged draft regardless of JSON spacing or field order.

Reconcile publication state and add typechecked native server/client examples.
Add optional semantic message overrides and state-only delivery events, stable
availability response codes and published-baseline rollback qualification in CI.
Preserve newer drafts saved in another tab when a submission succeeds. Return
the verification timeout response if the Turnstile response body stalls after headers.
Report exhausted provider failures as 502 and keep 504 for timeouts. Accept the JSON
media type with optional parameters. A failed widget render now offers a retry,
and calling an old disposer twice leaves a newer mount active.
This compatible candidate has its own package identity and archive. It is not
published and does not replace published 0.1.8 bytes.

## 0.1.8 - published

First public release after private 0.1.7 qualification. Runtime behavior and public
exports were unchanged from 0.1.7. Added public npm metadata, complete provenance,
packed-file exclusion checks, independent NodeNext/Bundler types and SSR import
qualification, fresh-build prepack and reproducible upgrade/rollback checks.
Published archive SHA256: `48d2d910c4e70d0459c9d398aa990d4a5e3beca26581059f3e0ca0fd3d32dd03`.

## 0.1.7 - private qualification

Shared contact client defers verification while initially offline and creates
fresh verification after reconnect without sending. Private archives 0.1.2 through
0.1.7 remain immutable; the server behavior is unchanged from private 0.1.3.
