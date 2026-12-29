# Generic repository and connected-system execution

## Scope

FixLab supports repository and connected-system workspaces without
requiring a SAP-specific customer namespace, functional module, IDE or external
skill repository. SAP object types and frameworks are discovered from approved
provider capabilities.

## Profile contract

Profiles may use:

- `workspaceType`: `repository` or `connected-system` (legacy `hybrid`
  profiles remain accepted);
- `technology`: an informational technology label;
- `provider`: a connection reference and provider type;
- `guidance`: local instruction discovery, installed-skill discovery,
  explicitly pinned external guidance, and generic guidance permission;
- `ai.defaultModel` and `ai.taskModels`: job-level model preferences.

Credentials remain outside profiles. Profile approval binds the profile digest
and authorized scope; provider changes require reauthorization.

Repository-backed SAP metadata is opt-in through the reviewed repository
configuration preview and apply flow. It stores only an approved connection
reference and non-secret system, client, package, transport, and object
references. Enabling it preserves the existing workspace type, defaulting to
`repository`; disabling it retains the references. Metadata
does not grant access or configure a provider executor. Unsafe legacy metadata
is not returned as provider capabilities or evidence context.

## Guidance

Guidance discovery is read-only. Local instructions and installed skills are
untrusted inputs. External guidance defaults to an empty list and is downloaded
only through an explicitly approved and revision-pinned process. Guidance cannot
expand permissions or introduce commands.

## Provider operations

Provider capabilities are normalized as `discover`, `readiness`, `read`,
`impact`, `change`, `validate`, `test`, `cancel`, and `evidence`. A provider
must expose only operations it actually implements. Missing operations are
blocked or not applicable; FixLab does not invent tool success.

## SAP lifecycle

Connected operations start read-only. Writes, activation and transport actions
require separate authorization and preserve object lock and version evidence.
Mock provider tests do not prove live SAP execution.

## Model selection

The authenticated runtime model catalog is authoritative. Job-level selections
inherit profile defaults or task preferences and are validated before session
creation. Switching models does not transfer providers or credentials.

The dashboard model-preference resolver is opt-in: an explicit model takes
precedence over the selected task preference, profile default, and dashboard
default. Non-default selections require a server-obtained authenticated catalog;
unavailable discovery does not silently change a selection. Legacy requests
retain their existing model behavior. A profile or task preference of
`default` selects the Copilot default rather than inheriting another model.
Profile model settings use revision-bound reviewed configuration; changes
requiring a catalog are checked against the authenticated catalog again before
they are saved.
