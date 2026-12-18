---
name: bootstrapp-flows
description: Read and edit a BootstrApp class's flow - the steps that run when its objects are created, updated or run an action (set a status, wait, send a notification, call an API, ...) - through the designer plugin's MCP tools. Use when the user wants something to happen automatically on a class's events without writing a script, or asks what a class's flow does.
license: Proprietary. Copyright (c) 2026 Crochik Software Solutions, LLC. Use requires agreement to its license terms and its prior written authorization; see LICENSE.
---

# Building flows

Every top level class of an app has a default **flow**: steps that run on its
events. The designer's flow builder edits it; so do the MCP's flow tools,
which come with the **designer plugin**. A class can have other flows too (a
record moves onto one with an Initiate Flow step); every flow tool takes an
optional `flowId` for those, and works on the default flow without it. The tools' arguments and results
are in the server's `bootstrapp://reference/tools.md` ("Flows"); this skill
is the workflow.

## Flow or script?

- A **flow step** runs a ready-made action with options: set the object's
  status, wait (a delayed trigger), notify, send an email or SMS, call an
  OpenAPI operation, start another flow, ... Use it when one of the
  actions fits, configured rather than coded.
- A **script** (an action's, or a class event script on created / updated,
  see `bootstrapp-actions` and `bootstrapp-apiscript`) is code. Use it for
  logic, several writes, or anything no step action does.

Both live in the same flow: an action's script and a class event script are
Run Script steps there, shown by `get_flow` with `managedBy`. Change those
only through their own tools; the flow tools refuse them. To limit an
action to some statuses, use `replace_action_statuses` (see
`bootstrapp-actions`, "Statuses").

Changing a flow, in these tools or the designer's flow builder, needs the
class's design permissions for each step touched (`Steps`; `ActionScripts` /
`ClassEvents` for script steps; plus `Elevated` for a script that runs
elevated or as a profile), on your own app's classes too: see the
`bootstrapp-access` skill, "Design permissions". Reading a flow takes owning
the app or any design permission on the class.

## Words

- **Trigger**: an event that starts steps (a system event such as created or
  updated, a user action, a scheduled event).
- **Step**: runs one action on its trigger, with that action's options.
- **Output**: an event a step fires (a delay's "later", a condition's
  true / false); it starts the steps under it.
- **Lane**: an object status; a step in a lane runs only for objects in
  that status (no lane = any status). A step on an output stays in its
  parent's lane.

## Workflow

1. The app must have the plugin: `add_plugin(appName, "designer")` (it also
   puts the designer's API in the app's spec; see `bootstrapp-client`).
2. `get_flow(fullObjectType)` to see what is there and get the ids.
3. `get_flow_actions(fullObjectType, trigger?)` for the actions, then with
   `action` for the one you want: its `fields` are the option keys. A field
   that takes a status, class or other record wants its id.
4. `get_flow_placeholders` (on an existing step) for the `{{...}}` values an
   option can use, such as `{{Object.Name}}`.
5. `add_flow_step(fullObjectType, trigger, action, options, description?,
   objectStatus?)`. Chain with the returned outputs' `eventId`s as the next
   steps' `trigger`.
6. Change with `replace_flow_step` (send only what changes) and
   `replace_flow_step_output` (an output's description and color).
   `replace_flow_step`'s `objectStatus` (a status's name or id, or `any`)
   moves a step to another lane, with every step under it; move the step a
   trigger starts, since a chained step follows its parent.
7. `remove_flow_step` deletes the step **and every step under it** and can't
   be undone: run `get_flow` first and confirm with the user what goes.

Flows aren't recorded in `bootstrapp/` yet: the server is their source of
truth, so read them with `get_flow` rather than from files.
