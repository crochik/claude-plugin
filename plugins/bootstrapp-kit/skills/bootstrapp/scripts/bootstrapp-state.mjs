#!/usr/bin/env node
// Copyright (c) 2026 Crochik Software Solutions, LLC. All rights reserved.
// Proprietary; use requires agreement to CSS license terms and prior written
// authorization from CSS. See LICENSE.
// Inspect a bootstrapp/ folder: validate manifests, compare them with the
// applied.json ledger, print the MCP calls a sync needs, and record applied items.
//
// Usage:
//   node bootstrapp-state.mjs status            [--dir bootstrapp] [--json]
//   node bootstrapp-state.mjs check             [--dir bootstrapp] [--json]
//   node bootstrapp-state.mjs plan              [--dir bootstrapp] [--summary]
//   node bootstrapp-state.mjs record <kind> <name...> [--dir bootstrapp] [--id <networkPolicyId>]
//        kind: app | profile | class | access | action | action-access | plugin | shared-script | script | event-script | network-policy | webhook | assistant | auth
//        (network-policy: --id is the id replace_network_policy returned)
//
// No dependencies; Node 18+.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const args = process.argv.slice(2);
const command = args[0] ?? "status";
const dirFlag = args.indexOf("--dir");
const dir = dirFlag >= 0 ? args[dirFlag + 1] : "bootstrapp";
const asJson = args.includes("--json");
const summary = args.includes("--summary");
const idFlag = args.indexOf("--id");
const recordedId = idFlag >= 0 ? args[idFlag + 1] : undefined;
const positional = args.slice(1).filter((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--dir" && all[i - 1] !== "--id");

const SNAKE = /^[a-z][a-z0-9_]*$/;
const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const CAMEL = /^[a-z][A-Za-z0-9]*$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
// init_app's clientId (OIDC client_id, unique across the platform); the app name when left out
const CLIENT_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const SCOPES = ["Instance", "Bulk", "Class"];

// Access control (see the bootstrapp-access skill). Names as the MCP tools take them.
const DEFAULT_PROFILE = "Admin"; // created by init_app, always full access, can't be restricted
const CLASS_PERMISSIONS = ["Read", "Create", "Update", "Delete", "Import", "Export", "BulkDelete", "BulkTag", "Customize", "DeepClone", "ReadOnly", "ReadWrite", "Full"];
const FIELD_PERMISSIONS = ["Read", "Update", "SetOnCreate", "Reset", "CreateOnDemand"];
const RELATION_PERMISSIONS = ["Read"];
const RELATION_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const BITWISE_OPERATORS = ["BitsAllSet", "BitsAnySet", "BitsAnyClear", "BitsAllClear"];
const OPERATORS = ["Eq", "Ne", "Gt", "Gte", "Lt", "Lte", "In", "Nin", ...BITWISE_OPERATORS];
const CONTEXT_KEYS = ["AccountId", "OrganizationId", "UserId", "EntityId", "ProfileId", "ClientId", "AllProfileIds", "AllUserIds", "AllOrganizationIds", "AllEntityIds"];
const CONTEXT_VALUE = /^\{\{\s*context\s+"(?<key>[^"]+)"\s*\}\}$/;
const PROVIDERS = ["Microsoft", "Google", "Salesforce", "GitHub"];
const SIGNUP = ["open", "invite_only"];
// calculated claims: the server refuses these names (they'd take over identity, account, profile, role or MCP access)
const CLAIM_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const RESERVED_CLAIMS = new Set(["sub", "name", "given_name", "family_name", "middle_name", "nickname", "preferred_username", "email", "email_verified",
  "phone_number", "phone_number_verified", "role", "client_id", "scope", "jti", "iss", "aud", "exp", "nbf", "iat",
  "auth_time", "idp", "amr", "acr", "azp", "sid", "nonce", "at_hash", "c_hash", "cnf", "act", "may_act"]);
const RESERVED_CLAIM_PREFIXES = ["pi_", "client_", "mcp_", "http"];
const CLAIM_PATH = /^(Objects\.(User|Organization|Account)(\..+)?|Object\.ProfileId)$/;
// words the ApiScript grammar reserves: a property with one of these names can't follow "." in a script
const SCRIPT_RESERVED = new Set(["as", "from", "of", "number", "string", "boolean", "any", "Record", "import", "const", "let", "function", "if", "else", "for", "while", "return", "throw", "true", "false", "null"]);
const INT32_MAX = 2147483647;
const KINDS = { app: null, profile: "profiles", class: "classes", access: "access", action: "actions", "action-access": "actionAccess", plugin: "plugins", "shared-script": "sharedScripts", script: "scripts", "event-script": "eventScripts", "network-policy": "networkPolicies", webhook: "webhooks", assistant: "assistants", auth: null };
// network/<name>.json: the HTTP calls (@system.http) a run started by one of the scripts it lists may make, the actions and
// shared scripts it calls included (replace_network_policy + set_script_network_policy). The server keeps policies by id
// (ledger) and saves them inactive: someone activates them outside the MCP server, and a change to an active one is
// saved as a new policy with a new id
const POLICY_ID = "<id replace_network_policy returned>";
// plugins/<name>.json: an optional plugin the app adds (add_plugin, with its optional settings), so its scripts can import @plugin.<name>
const PLUGIN_PREFIX = "@plugin.";
// an account's own API plugins: module @api.<name>, plugin name api.<name>
const API_PREFIX = "@api.";
// dotted names are fine (o365.email, google.push): the module is @plugin.<name> as is
const PLUGIN_NAME = /^(api\.)?[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const pluginModule = (name) => name.startsWith("api.") ? `@${name}` : `${PLUGIN_PREFIX}${name}`;
const HTTP_SCHEMES = ["https", "http"];
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
// events/<fullObjectType>.<created|updated>.<scriptName>.ts: one of the scripts a class runs after one of its objects
// is created or updated (several per event, one per behavior)
const CLASS_EVENTS = { created: "Created", updated: "Updated" };
const EVENT_FILE = /^(?<cls>.+)\.(?<event>created|updated)\.(?<script>[^.]+)$/;
// webhooks/<name>.json: the replace_webhook arguments (without appName). replace_webhook makes the event classes:
// app.<app>.webhook.WebhookEvent (the base) and app.<app>.webhook.<Name>WebhookEvent per webhook
// assistants/<name>.json: an ai.Assistant for @plugin.llm chats, { name, ...the replace_assistant assistant argument }
const ASSISTANT_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const ASSISTANT_PROVIDERS = ["openai", "anthropic", "gemini"];
const ASSISTANT_FIELDS = ["name", "description", "provider", "model", "systemPrompt", "welcomeMessage", "inputs", "responseClass", "contentType", "chatStatuses", "profiles"];
const ASSISTANT_STATUSES = ["New", "Ready", "Generating", "Error"];
const WEBHOOK_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const WEBHOOK_FORMATS = ["json", "form", "xml", "raw"];
const WEBHOOK_AUTH = {
  none: [], hmac: ["header", "secret"], bearer: ["token"], apikey: ["token"], basic: ["username", "password"], ipAllowlist: ["ranges"],
  twilio: ["token"], ecdsa: ["publicKey"], stripe: ["secret"], docuseal: ["secret"], openphone: ["secret"], clientCert: ["thumbprints|subject"], bodyField: ["path", "value"],
  appCheck: ["projectNumber"], captcha: ["provider", "secret"], honeypot: ["field"],
};
// steps that need no secret only the caller has: a webhook made only of these is public (anyone can call it)
const WEBHOOK_PUBLIC_AUTH = ["none", "appCheck", "captcha", "honeypot"];
const CAPTCHA_PROVIDERS = ["turnstile", "hcaptcha", "recaptcha"];
const WEBHOOK_SECRETS = ["secret", "token", "password"];
const ENV_VALUE = /^\$\{env:(?<name>[A-Za-z_][A-Za-z0-9_]*)\}$/;
const webhookEventClass = (appName, name) => `app.${appName}.webhook.${name.charAt(0).toUpperCase()}${name.slice(1)}WebhookEvent`;

function fail(message) {
  console.error(`bootstrapp-state: ${message}`);
  process.exit(2);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return { $error: `${path}: ${e.message}` };
  }
}

function listFiles(sub, ext) {
  const path = join(dir, sub);
  if (!existsSync(path)) return [];
  return readdirSync(path).filter((f) => f.endsWith(ext)).sort().map((f) => join(path, f));
}

// JSON Schema keywords that start with "$" and must reach the server
// ("$ref" is how a property embeds a registered class).
const SCHEMA_KEYWORDS = new Set(["$ref", "$defs", "$id", "$schema", "$anchor", "$dynamicRef", "$dynamicAnchor"]);

// Drop human-only "$" keys (like "$notes"), keep JSON Schema keywords, then
// serialize with sorted keys so formatting changes don't count as changes.
function strip(value) {
  if (Array.isArray(value)) return value.map(strip);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (!key.startsWith("$") || SCHEMA_KEYWORDS.has(key)) out[key] = strip(value[key]);
    }
    return out;
  }
  return value;
}

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

const USES_ELEVATED = /\.elevated\s*\(/;
// "elevated" (as the account), "runAsProfile" (as that profile; never both) and "timeoutSeconds" in an action manifest go to
// replace_action_script (elevated, profile, timeoutSeconds), not register_action, so they are part of the script's hash and not the action's.
const actionArgs = (data) => { const { elevated, runAsProfile, timeoutSeconds, ...rest } = strip(data); return rest; };
const scriptHash = (text, action) => {
  const grant = action?.runAsProfile ? `${text}\n// as ${action.runAsProfile}` : action?.elevated === true ? `${text}\n// elevated` : text;
  return hash(action?.timeoutSeconds !== undefined ? `${grant}\n// timeout ${action.timeoutSeconds}` : grant);
};
// events/<name>.json (optional) holds what replace_class_event_script takes besides the script: runAsProfile
const eventHash = (event) => hash(event.data?.runAsProfile ? `${event.text}\n// as ${event.data.runAsProfile}` : event.text);
const hashJson = (value) => hash(JSON.stringify(strip(value)));
// replace_script takes the manifest's fields and the script together, so both are one item
const sharedHash = (shared) => hash(`${JSON.stringify(strip(shared.data ?? {}))}\n${shared.text ?? ""}`);

// Shared scripts a script calls: scripts.<name>(...) through its import of app.<app>.scripts
function sharedCalls(text, appName) {
  if (!text || !appName) return [];
  const module = `app.${appName}.scripts`;
  const aliases = [...text.matchAll(/import\s+\*\s+as\s+([A-Za-z_]\w*)\s+from\s+["']([^"']+)["']/g)].filter((m) => m[2] === module || m[2] === `@objects.${module}`).map((m) => m[1]);
  return [...new Set(aliases.flatMap((alias) => [...text.matchAll(new RegExp(`\\b${alias}\\.([A-Za-z_]\\w*)\\s*\\(`, "g"))].map((m) => m[1])))];
}

function load() {
  if (!existsSync(dir)) return null;
  const app = existsSync(join(dir, "app.json")) ? readJson(join(dir, "app.json")) : null;
  const classes = listFiles("classes", ".json").map((file) => ({ file, data: readJson(file) }));
  const actions = listFiles("actions", ".json").map((file) => ({ file, data: readJson(file) }));
  const scripts = listFiles("scripts", ".ts").map((file) => ({ file, name: basename(file, ".ts"), text: readFileSync(file, "utf8") }));
  const events = listFiles("events", ".ts").map((file) => {
    const name = basename(file, ".ts");
    const match = EVENT_FILE.exec(name);
    const json = join(dir, "events", `${name}.json`);
    return { file, name, fullObjectType: match?.groups.cls ?? null, classEvent: match ? CLASS_EVENTS[match.groups.event] : null, scriptName: match?.groups.script ?? null, text: readFileSync(file, "utf8"),
      data: existsSync(json) ? readJson(json) : null };
  });
  const profiles = listFiles("profiles", ".json").map((file) => ({ file, data: readJson(file) }));
  // shared/<scriptName>.json (the replace_script arguments) next to shared/<scriptName>.ts (its script)
  const sharedNames = [...new Set([...listFiles("shared", ".json"), ...listFiles("shared", ".ts")].map((file) => basename(file).replace(/\.(json|ts)$/, "")))].sort();
  const shared = sharedNames.map((name) => {
    const json = join(dir, "shared", `${name}.json`);
    const ts = join(dir, "shared", `${name}.ts`);
    return { name, file: json, data: existsSync(json) ? readJson(json) : null, text: existsSync(ts) ? readFileSync(ts, "utf8") : null };
  });
  // access/<profileName>/<fullObjectType>.json, and access/actions/<actionName>.json
  const accessDir = join(dir, "access");
  const profileDirs = existsSync(accessDir)
    ? readdirSync(accessDir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "actions").map((d) => d.name).sort()
    : [];
  const access = profileDirs.flatMap((folder) => listFiles(join("access", folder), ".json").map((file) => ({ file, folder, data: readJson(file) })));
  const actionAccess = listFiles(join("access", "actions"), ".json").map((file) => ({ file, data: readJson(file) }));
  const webhooks = listFiles("webhooks", ".json").map((file) => ({ file, data: readJson(file) }));
  const assistants = listFiles("assistants", ".json").map((file) => ({ file, data: readJson(file) }));
  const auth = existsSync(join(dir, "auth.json")) ? { file: join(dir, "auth.json"), data: readJson(join(dir, "auth.json")) } : null;
  const network = listFiles("network", ".json").map((file) => ({ file, data: readJson(file) }));
  const plugins = listFiles("plugins", ".json").map((file) => ({ file, data: readJson(file) }));
  const ledgerPath = join(dir, "applied.json");
  const ledger = existsSync(ledgerPath) ? readJson(ledgerPath) : {};
  for (const key of ["profiles", "classes", "access", "actions", "actionAccess", "plugins", "sharedScripts", "scripts", "eventScripts", "networkPolicies", "webhooks", "assistants"]) ledger[key] ??= {};
  return { app, classes, actions, scripts, events, shared, profiles, access, actionAccess, webhooks, assistants, auth, network, plugins, ledger, ledgerPath };
}

const accessName = (data) => `${data.profileName}/${data.fullObjectType}`;

// The server's name of each local script that starts a run (actions and class event scripts), the one set_script_network_policy takes
function scriptServerNames(state) {
  const names = new Map();
  for (const script of state.scripts) {
    const action = state.actions.find((a) => !a.data.$error && a.data.actionName === script.name)?.data;
    if (action?.fullObjectType) names.set(`${action.fullObjectType}.${script.name}`, `scripts/${script.name}.ts`);
  }
  for (const event of state.events) {
    if (!event.fullObjectType) continue;
    names.set(`${event.fullObjectType}#${event.classEvent.toLowerCase()}#${event.scriptName}`, `events/${event.name}.ts`);
  }
  return names;
}

// ---------------------------------------------------------------- checks

function check(state) {
  const problems = [];
  const error = (where, message) => problems.push({ level: "error", where, message });
  const warn = (where, message) => problems.push({ level: "warning", where, message });

  const { app } = state;
  if (!app) {
    error("app.json", "missing; create it with name, title and description");
  } else if (app.$error) {
    error("app.json", app.$error);
  } else {
    if (!SNAKE.test(app.name ?? "")) error("app.json", `name "${app.name}" must be snake_case (lowercase letters, digits, underscores)`);
    if (!app.title) error("app.json", "title is required");
    if (!app.description || app.description.length < 20) error("app.json", "description should be a real paragraph");
    if (app.clientId !== undefined && !CLIENT_ID.test(app.clientId)) error("app.json", `clientId "${app.clientId}" must start with a letter and use only letters, digits, _ and - (up to 64)`);
    if (app.copyAccessFrom !== undefined && (typeof app.copyAccessFrom !== "string" || !app.copyAccessFrom.trim())) error("app.json", "copyAccessFrom must be a profile id or the name of a profile no app holds (e.g. Admin)");
    if (app.copyAccessFrom !== undefined && !state.auth?.data?.$error && (state.auth?.data?.signupProfile ?? DEFAULT_PROFILE).toLowerCase() === DEFAULT_PROFILE.toLowerCase()) warn("app.json", "copyAccessFrom: new users sign up with the default profile and get that access too; set a restricted signup profile in auth.json unless the app is for the account's admins only");
  }
  const root = app?.name ? `app.${app.name}` : null;

  const byName = new Map();
  for (const { file, data } of state.classes) {
    if (data.$error) { error(file, data.$error); continue; }
    byName.set(data.fullObjectType, data);
  }

  const propsOf = (cls, seen = new Set()) => {
    const own = cls?.schema?.properties ?? {};
    const base = cls?.baseObjectType && !seen.has(cls.baseObjectType) ? byName.get(cls.baseObjectType) : null;
    return base ? { ...propsOf(base, seen.add(cls.baseObjectType)), ...own } : own;
  };

  for (const { file, data: cls } of state.classes) {
    if (cls.$error) continue;
    const name = cls.fullObjectType;
    const where = `classes/${basename(file)}`;
    if (!name) { error(where, "fullObjectType is required"); continue; }
    if (basename(file) !== `${name}.json`) warn(where, `file name should be ${name}.json`);

    const parts = name.split(".");
    const short = parts.at(-1);
    const ns = parts.slice(0, -1).join(".");
    if (cls.aliases !== undefined) {
      if (!Array.isArray(cls.aliases) || cls.aliases.some((x) => typeof x !== "string" || !x.trim())) error(where, "aliases must be a list of names (strings)");
      else if (cls.aliases.length > 20) error(where, "a class can have at most 20 aliases");
      else for (const alias of cls.aliases) if (alias.trim().length > 60) error(where, `alias "${alias}" is too long: at most 60 characters`);
    }

    // a class outside the app's namespace is proposed as a draft (add_class_draft/replace_class_draft) the user applies
    const draft = isDraftClass(root, name);
    if (draft) {
      if (parts[0] === "app" && parts.length > 2) warn(where, `outside ${root}: it goes to the user as a class draft, and the app that owns that namespace may change it too`);
      if (cls.discriminatorValue && (cls.collectionName != null || cls.databaseName != null)) warn(where, "a discriminated class keeps its records in its base's collection and database: leave collectionName and databaseName out");
      if (inlineClassNames(cls.schema, name).length) error(where, `class drafts (classes outside ${root}) hold one class: replace the inline objects with a $ref to an embedded class (it may be another class draft)`);
      if (cls.type === "Embedded" && (cls.collectionName != null || cls.databaseName != null)) error(where, "embedded classes have no collectionName or databaseName: their records are kept in the classes that embed them");
    } else if (cls.collectionName != null || cls.databaseName != null) {
      error(where, `collectionName and databaseName are only for class drafts (classes outside ${root}): app classes keep their records where the server puts them`);
    }
    if (cls.collectionName != null && (typeof cls.collectionName !== "string" || !cls.collectionName.trim() || /[$\0]/.test(cls.collectionName) || cls.collectionName.trim().startsWith("system."))) {
      error(where, 'collectionName must be a MongoDB collection name: not empty, no $ or null character, not starting with "system."');
    }
    if (cls.databaseName != null && (typeof cls.databaseName !== "string" || cls.databaseName.trim().length >= 64 || /[\/\\. "$*<>:|?\0]/.test(cls.databaseName.trim()))) {
      error(where, 'databaseName must be a MongoDB database name (under 64 characters, no /\\. "$*<>:|? or spaces), or "" for the main database');
    }
    for (const seg of parts.slice(0, -1)) if (!SNAKE.test(seg)) error(where, `namespace segment "${seg}" must be snake_case`);
    if (!PASCAL.test(short)) warn(where, `class name "${short}" should be PascalCase`);
    if (["User", "Group"].includes(short)) error(where, "User and Group are platform classes; reference them by a *Id field instead");
    if (root && ns === `${root}.webhook` && cls.type === "TopLevel") error(where, `top-level classes in ${root}.webhook are webhook event classes, made by replace_webhook from webhooks/*.json; keep only embedded body classes here`);

    if (!["TopLevel", "Embedded"].includes(cls.type)) error(where, `type must be TopLevel or Embedded, got ${cls.type}`);
    if (!Array.isArray(cls.indexedFields)) error(where, "indexedFields is required (use [] for embedded classes)");
    if (!draft && cls.baseObjectType && root && !cls.baseObjectType.startsWith(`${root}.`)) error(where, `baseObjectType must live under ${root} (only a class draft, a class outside ${root}, may extend one outside it)`);
    if (cls.baseObjectType && !byName.has(cls.baseObjectType)) warn(where, `base class ${cls.baseObjectType} has no local manifest`);
    checkDiscriminator(cls, where, byName, error, warn);

    const schema = cls.schema;
    if (!schema || typeof schema !== "object") { error(where, "schema is required"); continue; }
    if (schema.type !== "object" && !schema.allOf) error(where, 'schema.type must be "object"');
    checkSchemaNode(schema, "schema", where, error, warn, true);

    for (const { path, ref } of schemaRefs(schema)) {
      if (!ref.startsWith(REF_PREFIX)) { error(where, `${path}: $ref must be ${REF_PREFIX}<full class name>`); continue; }
      const target = ref.slice(REF_PREFIX.length);
      const embedded = byName.get(target);
      if (target === name) error(where, `${path}: a class cannot embed itself`);
      else if (!embedded) warn(where, `${path}: embedded class ${target} has no local manifest; it must exist on the server (or be added there) before the class is used`);
      else if (embedded.type !== "Embedded") error(where, `${path}: ${target} is top-level and cannot be embedded; store its _id in a <name>Id field with a foreign key`);
    }
    for (const nested of inlineClassNames(schema, name)) {
      if (byName.has(nested)) error(where, `inline object creates embedded class ${nested}, which clashes with an existing manifest; use a $ref instead`);
    }

    const props = propsOf(cls);
    if (cls.type === "TopLevel") {
      if (root && ns !== root) warn(where, `top-level class outside ${root}; actions and class event scripts on it don't run (see the server's platform-notes.md)`);
      const id = props._id;
      if (!id) error(where, "top-level classes need an _id property (string, format uuid)");
      else if (id.type !== "string" || id.format !== "uuid") error(where, "_id must be { type: string, format: uuid }");
      if (!cls.baseObjectType && !(schema.required ?? []).includes("_id")) warn(where, "_id should be listed in required");
      if (Array.isArray(cls.indexedFields) && !cls.indexedFields.includes("_id")) warn(where, "indexedFields should include _id");
    } else if (cls.type === "Embedded") {
      if (schema.properties?._id) warn(where, "embedded classes should not declare _id");
      if (cls.indexedFields?.length) error(where, "embedded classes must use indexedFields: []");
    }

    for (const [field, prop] of Object.entries(schema.properties ?? {})) {
      if (SCRIPT_RESERVED.has(field)) warn(where, `property "${field}" is a reserved word in ApiScript, so scripts can't read or write it (input.${field} fails to save); rename it`);
      if (prop?.type === "integer" && [prop.maximum, prop.minimum, prop.exclusiveMaximum].some((v) => typeof v === "number" && (v > INT32_MAX || v < -INT32_MAX - 1))) {
        error(where, `property "${field}": integer fields are 32-bit signed (max ${INT32_MAX}) whatever maximum says; store larger values as a string (e.g. hex for colors)`);
      }
    }
    for (const field of cls.indexedFields ?? []) {
      if (!props[field]) error(where, `indexed field "${field}" is not a property`);
    }
    checkForeignKeys(cls, propsOf, where, byName, error, warn);
    checkRelationNames(cls, where, state.classes.map((c) => c.data).filter((c) => c && !c.$error), byName, error);
    for (const key of Object.keys(schema.properties ?? {})) {
      if (key !== "_id" && !CAMEL.test(key)) warn(where, `property "${key}" should be camelCase`);
    }
  }

  const profileNames = new Set(state.profiles.map((p) => p.data?.profileName).filter(Boolean));
  const actionNames = new Set();
  for (const { file, data: action } of state.actions) {
    const where = `actions/${basename(file)}`;
    if (action.$error) { error(where, action.$error); continue; }
    for (const key of ["fullObjectType", "actionName", "actionSummary", "actionDescription", "scope", "actionInputObjectType", "actionOutputObjectType"]) {
      if (!action[key]) error(where, `${key} is required`);
    }
    if (!action.actionName) continue;
    actionNames.add(action.actionName);
    if (basename(file) !== `${action.actionName}.json`) warn(where, `file name should be ${action.actionName}.json`);
    if (!CAMEL.test(action.actionName)) warn(where, "actionName should be camelCase");
    if (!SCOPES.includes(action.scope)) error(where, `scope must be one of ${SCOPES.join(", ")}`);
    if (action.elevated === undefined && !action.runAsProfile) warn(where, "elevated is not set; the script runs with the caller's access. Decide: false, true (as the account) or a runAsProfile (bootstrapp-apiscript skill, Elevated scripts)");
    else if (action.elevated !== undefined && typeof action.elevated !== "boolean") error(where, "elevated must be true or false");
    checkRunAsProfile(where, action.runAsProfile, action.elevated === true, profileNames, error, warn);
    if (action.timeoutSeconds !== undefined && !(Number.isInteger(action.timeoutSeconds) && action.timeoutSeconds >= 0 && action.timeoutSeconds <= 600)) {
      error(where, "timeoutSeconds must be a whole number from 1 to 600, or 0 for no limit");
    }

    // a class no app owns (system.*, designer classes): register_action and the other action tools take appName
    const external = isDraftClass(root, action.fullObjectType);
    if (external && action.appName !== app?.name) error(where, `${action.fullObjectType} is a class no app owns: set "appName": "${app?.name}" (needs your write access to classes (Update on ObjectType), ActionScripts in its design permissions and a flow on the class; bootstrapp-actions skill, Classes no app owns)`);
    else if (!external && action.appName !== undefined) error(where, "appName is only for a target class no app owns; leave it out for the app's own classes");
    const target = byName.get(action.fullObjectType);
    if (!target && !external) warn(where, `target ${action.fullObjectType} has no local manifest`);
    else if (target && target.type !== "TopLevel") error(where, "target must be a top-level class");

    for (const key of ["actionInputObjectType", "actionOutputObjectType"]) {
      const io = byName.get(action[key]);
      if (!action[key]) continue;
      if (!io) { warn(where, `${key} ${action[key]} has no local manifest`); continue; }
      if (io.type !== "Embedded") error(where, `${key} must be an embedded class`);
      if (root && action[key].split(".").slice(0, -1).join(".") === root) warn(where, `${key} should live in an actions namespace, not ${root}`);
    }

    const input = byName.get(action.actionInputObjectType);
    if (input) {
      const props = propsOf(input);
      const required = input.schema?.required ?? [];
      if (action.scope === "Instance" && !(props.id && required.includes("id"))) error(where, "Instance scope needs a required id (uuid) on the input class");
      if (action.scope === "Bulk" && !(props.ids?.type === "array" && required.includes("ids"))) error(where, "Bulk scope needs a required ids array on the input class");
      if (action.scope === "Class" && (props.id || props.ids)) error(where, "Class scope input must not declare id or ids");
    }
    const script = state.scripts.find((s) => s.name === action.actionName);
    if (!script) warn(where, `no script yet (scripts/${action.actionName}.ts)`);
    else {
      // the grant (elevated / runAsProfile) applies only inside session.elevated(() => ...)
      const granted = action.elevated === true || !!action.runAsProfile;
      const usesElevated = USES_ELEVATED.test(script.text ?? "");
      if (usesElevated && !granted) error(`scripts/${script.name}.ts`, "session.elevated needs a grant: set elevated true (as the account) or a runAsProfile in the action manifest");
      else if (granted && !usesElevated) warn(where, "the script never calls session.elevated, so it runs with the caller's access: wrap the calls that need the grant, or drop it");
    }
  }

  for (const script of state.scripts) {
    if (!actionNames.has(script.name)) warn(`scripts/${script.name}.ts`, "no matching action manifest");
  }

  const webhookClasses = new Set(state.app?.name ? state.webhooks.filter((w) => !w.data.$error && w.data.name).map((w) => webhookEventClass(state.app.name, w.data.name)) : []);
  for (const event of state.events) {
    const where = `events/${event.name}.ts`;
    if (!event.fullObjectType) { error(where, "name it <fullObjectType>.created.<scriptName>.ts or <fullObjectType>.updated.<scriptName>.ts"); continue; }
    if (event.data?.$error) error(`events/${event.name}.json`, event.data.$error);
    else if (event.data) {
      for (const key of Object.keys(event.data)) if (key !== "runAsProfile") warn(`events/${event.name}.json`, `${key} is not used (only runAsProfile)`);
      checkRunAsProfile(`events/${event.name}.json`, event.data.runAsProfile, false, profileNames, error, warn);
    }
    if (!IDENTIFIER.test(event.scriptName)) error(where, `script name "${event.scriptName}" must be an identifier such as updateOrderTotal`);
    else if (!CAMEL.test(event.scriptName)) warn(where, `script name "${event.scriptName}" should be camelCase`);
    const target = byName.get(event.fullObjectType);
    const webhookClass = webhookClasses.has(event.fullObjectType);
    if (!target && !webhookClass) warn(where, `class ${event.fullObjectType} has no local manifest; it must exist on the server (or be added there) before the class is used`);
    else if (target && target.type !== "TopLevel") error(where, "only top-level classes fire created and updated events");
    if (root && !webhookClass && event.fullObjectType.split(".").slice(0, -1).join(".") !== root) error(where, `only classes directly in ${root} (and webhook event classes, from webhooks/*.json) have a flow to run it from`);
    if (!event.text.trim()) error(where, "the script is empty");
  }

  checkAccess(state, byName, propsOf, error, warn);
  checkShared(state, byName, error, warn);
  checkWebhooks(state, byName, error, warn);
  checkAssistants(state, byName, error, warn);
  checkNetwork(state, error, warn);
  checkPlugins(state, error, warn);

  return problems;
}

function checkAssistants(state, byName, error, warn) {
  const plugins = new Set(state.plugins.filter((p) => !p.data.$error).map((p) => p.data.name));
  if (state.assistants.length && !plugins.has("llm")) warn("assistants/", 'assistants are for @plugin.llm chats: add plugins/llm.json ({ "name": "llm" })');
  const profiles = new Set(state.profiles.filter((p) => !p.data.$error).map((p) => p.data.name));
  for (const { file, data } of state.assistants) {
    const where = `assistants/${basename(file)}`;
    if (data.$error) { error(where, data.$error); continue; }
    if (!data.name || !ASSISTANT_NAME.test(data.name)) error(where, "name is required: 1 to 64 letters, digits, - or _");
    else if (basename(file, ".json") !== data.name) warn(where, `file name should be ${data.name}.json`);
    for (const key of Object.keys(data)) if (!ASSISTANT_FIELDS.includes(key)) error(where, `unknown field ${key}; use ${ASSISTANT_FIELDS.join(", ")}`);
    if (!ASSISTANT_PROVIDERS.includes(data.provider)) error(where, `provider must be one of ${ASSISTANT_PROVIDERS.join(", ")}`);
    if (data.responseClass && !byName.has(data.responseClass)) warn(where, `responseClass ${data.responseClass} has no local manifest; it must exist on the server`);
    for (const key of Object.keys(data.chatStatuses ?? {})) if (!ASSISTANT_STATUSES.includes(key)) error(where, `chatStatuses: ${key} is not one of ${ASSISTANT_STATUSES.join(", ")}`);
    for (const profile of data.profiles ?? []) if (profiles.size && !profiles.has(profile)) warn(where, `profiles: ${profile} has no manifest in profiles/`);
  }
}

function checkWebhooks(state, byName, error, warn) {
  const appName = state.app?.name;
  for (const { file, data: hook } of state.webhooks) {
    const where = `webhooks/${basename(file)}`;
    if (hook.$error) { error(where, hook.$error); continue; }
    if (!CAMEL.test(hook.name ?? "")) { error(where, `name "${hook.name}" must be camelCase, such as stripe or githubPullRequests`); continue; }
    if (basename(file) !== `${hook.name}.json`) warn(where, `file name should be ${hook.name}.json`);
    if ("appName" in hook) warn(where, "appName comes from app.json; leave it out");
    if ("rotateUrl" in hook) error(where, "rotateUrl is a one-off: call replace_webhook with rotateUrl: true yourself, don't keep it in the manifest");

    if (!hook.bodyClass) error(where, "bodyClass is required: the embedded class the parsed body is stored as");
    else {
      const body = byName.get(hook.bodyClass);
      if (appName && !hook.bodyClass.startsWith(`app.${appName}.`)) error(where, `bodyClass must live under app.${appName}`);
      if (!body) warn(where, `body class ${hook.bodyClass} has no local manifest; it must exist on the server (or be added there) before the class is used`);
      else if (body.type !== "Embedded") error(where, `body class ${hook.bodyClass} must be Embedded`);
    }

    if (!Array.isArray(hook.auth) || !hook.auth.length) error(where, 'auth is required: the provider\'s checks, or [{ "type": "none" }] for a webhook anyone with the URL can call');
    else {
      if (hook.auth.some((a) => a?.type === "none") && hook.auth.length > 1) error(where, "auth: none can't be combined with other steps");
      hook.auth.forEach((step, i) => {
        const required = WEBHOOK_AUTH[step?.type];
        if (!required) { error(where, `auth[${i}]: unknown type ${step?.type}; use one of ${Object.keys(WEBHOOK_AUTH).join(", ")}`); return; }
        for (const field of required) {
          if (!field.split("|").some((f) => step[f] !== undefined && step[f] !== "" && !(Array.isArray(step[f]) && !step[f].length))) error(where, `auth[${i}] (${step.type}) needs ${field.replace("|", " or ")}`);
        }
        if (step.type === "captcha" && step.provider && !CAPTCHA_PROVIDERS.includes(step.provider)) error(where, `auth[${i}] (captcha): provider must be one of ${CAPTCHA_PROVIDERS.join(", ")}`);
        if (step.type === "captcha" && step.minScore !== undefined && !(step.minScore >= 0 && step.minScore <= 1)) error(where, `auth[${i}]: minScore must be between 0 and 1`);
        if (step.type === "appCheck" && step.projectNumber !== undefined && !/^\d+$/.test(String(step.projectNumber))) error(where, `auth[${i}] (appCheck): projectNumber is the Firebase project's number (digits), not its id`);
        for (const field of WEBHOOK_SECRETS) {
          const value = step[field];
          if (typeof value !== "string" || ENV_VALUE.test(value)) continue;
          if (value === "generate") {
            if (!["bearer", "apikey", "basic"].includes(step.type)) error(where, `auth[${i}].${field}: "generate" only works for bearer, apikey and basic; a ${step.type} secret comes from the provider`);
            else warn(where, `auth[${i}].${field}: "generate" makes a new secret on every apply; after the first, save the returned one in .env and write \${env:NAME} here`);
          } else if (value === "set") warn(where, `auth[${i}].${field}: "set" keeps the server's secret, but a new environment can't be set up from this manifest; prefer \${env:NAME}`);
          else error(where, `auth[${i}].${field}: don't commit secrets; write \${env:NAME} and put the value in .env`);
        }
      });
    }

    if (Array.isArray(hook.auth) && hook.auth.length && hook.auth.every((a) => WEBHOOK_PUBLIC_AUTH.includes(a?.type))) {
      if (!hook.auth.some((a) => a?.type === "appCheck" || a?.type === "captcha")) {
        warn(where, "public webhook with nothing that tells real callers from scripts: add an appCheck step (apps) or a captcha step (web pages), unless it's a provider you can't verify; the Created script copies only the fields it expects and sends no email or SMS to addresses from the body");
      }
    }
    if (hook.rateLimit !== undefined && hook.rateLimit !== "default") {
      const r = hook.rateLimit;
      if (typeof r !== "object" || r === null || Array.isArray(r)) error(where, 'rateLimit must be { perIp, perWebhook, windowSeconds } or "default"');
      else {
        if ((r.perIp ?? 0) < 0 || (r.perWebhook ?? 0) < 0) error(where, "rateLimit counts can't be negative (0 = no limit on that count)");
        if (r.windowSeconds !== undefined && !(r.windowSeconds >= 1 && r.windowSeconds <= 86400)) error(where, "rateLimit windowSeconds must be between 1 and 86400");
      }
    }
    if (hook.maxBodyBytes !== undefined && !(Number.isInteger(hook.maxBodyBytes) && hook.maxBodyBytes >= 0)) error(where, "maxBodyBytes must be a whole number of bytes (0 = the default)");
    for (const origin of hook.allowedOrigins ?? []) {
      if (!/^https?:\/\/[^/?#\s]+\/?$/i.test(origin)) error(where, `allowedOrigins: ${origin} is not an origin; use https://host[:port], no path`);
    }
    for (const key of ["redirect", "failureRedirect"]) {
      const url = hook.response?.[key];
      if (url !== undefined && url !== null && url !== "" && !/^https?:\/\/\S+$/i.test(String(url).replace(/{{[^}]*}}/g, "x"))) error(where, `response.${key} must be an absolute http(s) URL`);
    }
    for (const method of hook.methods ?? []) if (!WEBHOOK_METHODS.includes(method)) error(where, `methods: ${method} is not one of ${WEBHOOK_METHODS.join(", ")}`);
    if (hook.methods && !hook.methods.length) error(where, "methods can't be empty (leave it out for POST)");
    if (hook.format !== undefined && !WEBHOOK_FORMATS.includes(hook.format)) error(where, `format must be one of ${WEBHOOK_FORMATS.join(", ")}`);
    if (hook.dedupeKey && !/^(header|body):[^:\s]+$/.test(hook.dedupeKey)) error(where, "dedupeKey must be header:<name> or body:<dot.path>");
    if (!hook.dedupeKey) warn(where, "no dedupeKey: a delivery the provider sends again is saved twice, so the processing script must be safe to run twice");
    if (appName && !state.events.some((e) => e.fullObjectType === webhookEventClass(appName, hook.name) && e.classEvent === "Created")) {
      warn(where, `nothing processes its events yet: add events/${webhookEventClass(appName, hook.name)}.created.<scriptName>.ts`);
    }
  }
}

// runAsProfile: the app profile a script runs as (replace_action_script / replace_class_event_script "profile"), never with elevated
function checkRunAsProfile(where, value, elevated, profileNames, error, warn) {
  if (value === undefined || value === null) return;
  if (typeof value !== "string" || !value.trim()) { error(where, "runAsProfile must be the name of one of the app's profiles"); return; }
  if (elevated) error(where, "set elevated (run as the account) or runAsProfile (run as that profile), not both");
  if (!profileNames.has(value) && value.toLowerCase() !== DEFAULT_PROFILE.toLowerCase()) warn(where, `runAsProfile ${value} has no local profile manifest; it must already exist on the server`);
}

function checkShared(state, byName, error, warn) {
  const profileNames = new Set(state.profiles.map((p) => p.data?.profileName).filter(Boolean));
  for (const shared of state.shared) {
    const where = `shared/${shared.name}.json`;
    if (!IDENTIFIER.test(shared.name)) error(`shared/${shared.name}`, "the file name is the script's function name: use an identifier such as orderTotal");
    if (shared.text === null) warn(where, `no script yet (shared/${shared.name}.ts)`);
    if (!shared.data) { warn(`shared/${shared.name}.ts`, `no manifest (shared/${shared.name}.json with scriptName and description); it can't be applied`); continue; }
    const data = shared.data;
    if (data.$error) { error(where, data.$error); continue; }
    if (!data.scriptName) error(where, "scriptName is required");
    else if (data.scriptName !== shared.name) error(where, `scriptName "${data.scriptName}" doesn't match its file name ${shared.name}`);
    else if (!CAMEL.test(data.scriptName)) warn(where, "scriptName should be camelCase");
    if (!data.description) error(where, "description is required (what it does; callers see it in platform.d.ts)");
    if ("elevated" in data) error(where, "shared scripts have no elevated flag: they run with their caller's access, elevated only when the caller is");
    for (const key of ["inputObjectType", "outputObjectType"]) {
      if (data[key] === undefined || data[key] === "") continue;
      if (typeof data[key] !== "string") error(where, `${key} must be a class's full name`);
      else if (!byName.has(data[key])) warn(where, `${key} ${data[key]} has no local manifest; it must exist on the server (or be added there) before the class is used`);
    }
    if (data.profiles !== undefined && !Array.isArray(data.profiles)) { error(where, "profiles must be a list of profile names (leave it out to let every caller run it)"); continue; }
    for (const p of data.profiles ?? []) {
      if (p.toLowerCase() === DEFAULT_PROFILE.toLowerCase()) warn(where, `${DEFAULT_PROFILE} can always call it; no need to list it`);
      else if (!profileNames.has(p)) warn(where, `profile ${p} has no local manifest; it must exist on the server (or be added there) before the class is used`);
    }
  }

  const sharedNames = new Set(state.shared.map((s) => s.name));
  const appName = state.app?.name;
  const callers = [
    ...state.shared.map((s) => ({ where: `shared/${s.name}.ts`, text: s.text })),
    ...state.scripts.map((s) => ({ where: `scripts/${s.name}.ts`, text: s.text })),
    ...state.events.map((s) => ({ where: `events/${s.name}.ts`, text: s.text })),
  ];
  for (const { where, text } of callers) {
    for (const name of sharedCalls(text, appName)) {
      if (!sharedNames.has(name)) warn(where, `calls shared script ${name}, which has no local manifest; it must exist on the server (or be added there) before the class is used`);
    }
  }
}

function checkNetwork(state, error, warn) {
  const appName = state.app?.name;
  const local = scriptServerNames(state);
  // the scripts of the app's actions on classes no app owns: named <fullObjectType>.<actionName>, outside app.<appName>.
  const externalActionScripts = new Set(state.actions
    .filter((a) => !a.data.$error && a.data.fullObjectType && isDraftClass(appName && `app.${appName}`, a.data.fullObjectType))
    .map((a) => `${a.data.fullObjectType}.${a.data.actionName}`));
  const owner = new Map();
  for (const { file, data } of state.network) {
    const where = `network/${basename(file)}`;
    if (data.$error) { error(where, data.$error); continue; }
    if (!IDENTIFIER.test(data.name ?? "")) { error(where, "name is required: an identifier such as stripe"); continue; }
    if (basename(file) !== `${data.name}.json`) warn(where, `file name should be ${data.name}.json`);
    if (!data.description) warn(where, "description: say what the policy is for");
    if (!Array.isArray(data.rules)) error(where, "rules is required (a list; [] refuses every call)");
    for (const [i, rule] of (Array.isArray(data.rules) ? data.rules : []).entries()) {
      const at = `rules[${i}]`;
      const host = typeof rule?.host === "string" ? rule.host.trim() : "";
      if (!host) { error(where, `${at}.host is required`); continue; }
      if (host.includes("/")) error(where, `${at}.host must be the host alone (api.example.com), not a url`);
      else if (/^\*\.[^.]+$/.test(host)) error(where, `${at}.host ${host} matches a whole top level domain`);
      else if (host.slice(host.startsWith("*.") ? 2 : 0).includes("*")) error(where, `${at}.host: only a leading *. is allowed`);
      if (rule.schemes !== undefined && !(Array.isArray(rule.schemes) && rule.schemes.every((x) => HTTP_SCHEMES.includes(String(x).toLowerCase())))) error(where, `${at}.schemes must be a list of ${HTTP_SCHEMES.join(", ")}`);
      if (rule.methods !== undefined && !(Array.isArray(rule.methods) && rule.methods.every((x) => HTTP_METHODS.includes(String(x).toUpperCase())))) error(where, `${at}.methods must be a list of ${HTTP_METHODS.join(", ")}`);
      if ((rule.schemes ?? []).some((x) => String(x).toLowerCase() === "http")) warn(where, `${at}: http sends the request (and any key in it) unencrypted; use https unless the service has no https`);
    }
    if (data.scripts !== undefined && !Array.isArray(data.scripts)) { error(where, "scripts must be a list of script names"); continue; }
    for (const script of data.scripts ?? []) {
      if (appName && !String(script).startsWith(`app.${appName}.`) && !externalActionScripts.has(String(script))) error(where, `script ${script} isn't one of ${appName}'s (their names start with app.${appName}.)`);
      else if (appName && String(script).startsWith(`app.${appName}.scripts.`)) error(where, `script ${script} is a shared script: it runs under the policy of the action or class event script that calls it, so list that one instead`);
      else if (!local.has(script)) warn(where, `script ${script} has no local file; it must already exist on the server. Names: <fullObjectType>.<actionName>, <fullObjectType>#created#<name> or #updated#`);
      if (owner.has(script)) error(where, `script ${script} is also in network/${owner.get(script)}.json; a script has one network policy`);
      else owner.set(script, data.name);
    }
  }
}

// The plugins a script imports (import * as x from "@plugin.<name>")
function importedPlugins(text) {
  if (!text) return [];
  return [...new Set([...text.matchAll(/import\s+\*\s+as\s+[A-Za-z_]\w*\s+from\s+["']([^"']+)["']/g)].map((m) => m[1]).flatMap((m) => m.startsWith(PLUGIN_PREFIX) ? [m.slice(PLUGIN_PREFIX.length)] : m.startsWith(API_PREFIX) ? [m.slice(1)] : []))];
}

function checkPlugins(state, error, warn) {
  const declared = new Set();
  for (const { file, data } of state.plugins) {
    const where = `plugins/${basename(file)}`;
    if (data.$error) { error(where, data.$error); continue; }
    if (!PLUGIN_NAME.test(data.name ?? "")) { error(where, "name is required: the plugin's name from get_plugins (sample, not @plugin.sample; api.<name> for an account's @api.<name>)"); continue; }
    if (basename(file) !== `${data.name}.json`) warn(where, `file name should be ${data.name}.json`);
    if (data.settings !== undefined && (data.settings === null || typeof data.settings !== "object" || Array.isArray(data.settings) || Object.values(data.settings).some((v) => typeof v !== "string"))) {
      error(where, "settings must be an object of setting names and strings (get_plugin lists the plugin's settings); never secrets");
    }
    declared.add(data.name);
  }
  // saving a script that imports a plugin the app hasn't added fails
  const sources = [
    ...state.scripts.map((s) => [`scripts/${s.name}.ts`, s.text]),
    ...state.shared.map((s) => [`shared/${s.name}.ts`, s.text]),
    ...state.events.map((e) => [`events/${e.name}.ts`, e.text]),
  ];
  for (const [where, text] of sources) {
    for (const name of importedPlugins(text)) {
      if (!declared.has(name)) error(where, `imports ${pluginModule(name)}: add plugins/${name}.json ({ "name": "${name}" }) so the app adds it first`);
    }
  }
}

function checkAccess(state, byName, propsOf, error, warn) {
  const profileNames = new Set();
  const profiles = new Map();
  for (const { file, data } of state.profiles) {
    const where = `profiles/${basename(file)}`;
    if (data.$error) { error(where, data.$error); continue; }
    if (!data.profileName) { error(where, "profileName is required"); continue; }
    if (basename(file) !== `${data.profileName}.json`) warn(where, `file name should be ${data.profileName}.json`);
    if (data.profileName.toLowerCase() === DEFAULT_PROFILE.toLowerCase()) error(where, `${DEFAULT_PROFILE} is the app's default profile (created by init_app, always full access); don't declare it`);
    if (data.profileName === "actions") error(where, '"actions" is reserved (access/actions/ holds action access)');
    if (!data.description) error(where, "description is required (what users with this profile do)");
    if (data.copyAccessFrom) error(where, "copyAccessFrom isn't used in manifests: write the access/ files for this profile instead");
    profileNames.add(data.profileName);
    profiles.set(data.profileName, data);
  }
  const knownProfile = (name) => profileNames.has(name) || name?.toLowerCase() === DEFAULT_PROFILE.toLowerCase();

  for (const [name, data] of profiles) {
    const where = `profiles/${name}.json`;
    if (data.inheritsFrom !== undefined && !Array.isArray(data.inheritsFrom)) { error(where, "inheritsFrom must be a list of profile names"); continue; }
    for (const parent of data.inheritsFrom ?? []) {
      if (parent === name) error(where, "a profile can't inherit from itself");
      else if (!knownProfile(parent)) warn(where, `inherits from ${parent}, which has no local manifest; it must exist on the server (or be added there) before the class is used`);
    }
  }

  const badValues = (values, allowed) => (Array.isArray(values) ? values.filter((v) => !allowed.includes(v)) : null);

  // A class outside this app (another app's, or one no app owns) is granted to this app's profiles with profileApp: this app
  const appName = state.app?.name;
  const isOwnClass = (fullObjectType) => !appName || fullObjectType.startsWith(`app.${appName}.`);
  const checkProfileApp = (where, data) => {
    if (isOwnClass(data.fullObjectType)) {
      if (data.profileApp !== undefined && data.profileApp !== appName) error(where, `profileApp must be ${appName} (this app) or left out for its own classes`);
      return true;
    }
    if (data.profileApp !== appName) error(where, `${data.fullObjectType} isn't a class of ${appName}: set "profileApp": "${appName}" so the grant goes to this app's profile`);
    return false;
  };

  // inline objects are embedded classes without a manifest of their own (<parent>.<property>), granted like any other
  const inlineClasses = new Set([...byName.values()].flatMap((c) => inlineClassNames(c.schema, c.fullObjectType)));
  const accessFiles = new Map(state.access.filter((a) => !a.data.$error).map((a) => [`${a.data.profileName}/${a.data.fullObjectType}`, a.data]));

  for (const { file, folder, data } of state.access) {
    const where = `access/${folder}/${basename(file)}`;
    if (data.$error) { error(where, data.$error); continue; }
    if (!data.fullObjectType || !data.profileName) { error(where, "fullObjectType and profileName are required"); continue; }
    if (data.profileName !== folder) error(where, `profileName "${data.profileName}" doesn't match its folder ${folder}`);
    if (basename(file) !== `${data.fullObjectType}.json`) warn(where, `file name should be ${data.fullObjectType}.json`);
    const own = checkProfileApp(where, data);
    if (own && data.profileName.toLowerCase() === DEFAULT_PROFILE.toLowerCase()) { error(where, `${DEFAULT_PROFILE} always has full access and can't be restricted`); continue; }
    if (!knownProfile(data.profileName)) warn(where, `profile ${data.profileName} has no local manifest; it must exist on the server (or be added there) before the class is used`);

    const bad = badValues(data.permissions, CLASS_PERMISSIONS);
    if (!bad) error(where, "permissions is required (a list; [] removes the profile's access)");
    else if (bad.length) error(where, `unknown permissions ${bad.join(", ")}. Valid: ${CLASS_PERMISSIONS.join(", ")}`);
    const removing = Array.isArray(data.permissions) && data.permissions.length === 0;
    if (removing && (Object.keys(data.fieldPermissions ?? {}).length || Object.keys(data.relationPermissions ?? {}).length || data.constraints?.length || data.updateConstraints?.length || data.deleteConstraints?.length)) {
      error(where, "permissions [] removes access; don't combine it with field, relation or constraint settings");
    }

    const cls = byName.get(data.fullObjectType);
    if (!cls && own && !inlineClasses.has(data.fullObjectType)) warn(where, `class ${data.fullObjectType} has no local manifest; fields and constraints can't be checked`);
    const ownFields = cls?.schema?.properties ?? {};
    const all = cls ? propsOf(cls) : {};

    for (const [field, values] of Object.entries(data.fieldPermissions ?? {})) {
      if (cls && !ownFields[field]) error(where, all[field] ? `field ${field} is inherited from ${cls.baseObjectType}: set its access there` : `${data.fullObjectType} has no field ${field}`);
      const badField = badValues(values, FIELD_PERMISSIONS);
      if (!badField) error(where, `fieldPermissions.${field} must be a list ([] hides the field)`);
      else if (badField.length) error(where, `fieldPermissions.${field}: unknown ${badField.join(", ")}. Valid: ${FIELD_PERMISSIONS.join(", ")}`);
    }
    if (data.defaultFieldPermissions !== undefined) {
      const badDefault = badValues(data.defaultFieldPermissions, FIELD_PERMISSIONS);
      if (!badDefault) error(where, "defaultFieldPermissions must be a list");
      else if (badDefault.length) error(where, `defaultFieldPermissions: unknown ${badDefault.join(", ")}. Valid: ${FIELD_PERMISSIONS.join(", ")}`);
    }
    for (const [relation, values] of Object.entries(data.relationPermissions ?? {})) {
      if (cls && !relationsOf(cls, byName).includes(relation)) warn(where, `relationPermissions.${relation}: ${data.fullObjectType} has no relation with that name (relations: ${relationsOf(cls, byName).join(", ") || "none"}); relation names dropped their namespace, e.g. app.x.Project is now Project`);
      const badRelation = badValues(values, RELATION_PERMISSIONS);
      if (!badRelation) error(where, `relationPermissions.${relation} must be a list`);
      else if (badRelation.length) error(where, `relationPermissions.${relation}: only Read, or [] to hide it`);
    }

    const shorthands = { ReadOnly: ["Read"], ReadWrite: ["Read", "Create", "Update"], Full: ["Read", "Create", "Update", "Delete"] };
    const granted = (Array.isArray(data.permissions) ? data.permissions : []).flatMap((p) => shorthands[p] ?? [p]);
    const grants = (...names) => names.some((n) => granted.includes(n));
    if (data.updateConstraints?.length && !grants("Update", "Delete", "BulkDelete", "BulkTag")) error(where, "updateConstraints narrow Update and Delete, but permissions grant neither");
    if (data.deleteConstraints?.length && !grants("Delete", "BulkDelete")) error(where, "deleteConstraints narrow Delete, but permissions don't grant it");

    // a field holding an embedded class is read and written with the profile's access to that class too: without Read the
    // field is left out of reads, and writes keep only the embedded fields the profile can SetOnCreate (no error either way)
    if (cls && own && !removing) {
      const chain = [data.profileName, ...(profiles.get(data.profileName)?.inheritsFrom ?? [])];
      const fieldDefault = data.defaultFieldPermissions ?? [grants("Read") && "Read", grants("Update") && "Update", grants("Create") && "SetOnCreate"].filter(Boolean);
      for (const [field, target] of embeddedFields(cls)) {
        const perms = data.fieldPermissions?.[field] ?? fieldDefault;
        const reads = perms.includes("Read");
        const writes = perms.includes("Update") || perms.includes("SetOnCreate");
        if (!reads && !writes) continue;
        // first match over [profile, ...inheritsFrom], like the server
        const holder = chain.find((p) => accessFiles.has(`${p}/${target}`));
        if (!holder) { warn(where, `${field} holds embedded class ${target}, which has no access file for ${data.profileName}${chain.length > 1 ? " or the profiles it inherits from" : ""}: reads leave ${field} out and writes drop it. Add access/${data.profileName}/${target}.json`); continue; }
        const embedded = accessFiles.get(`${holder}/${target}`);
        const embeddedGrants = (Array.isArray(embedded.permissions) ? embedded.permissions : []).flatMap((p) => shorthands[p] ?? [p]);
        const embeddedSets = embeddedGrants.includes("Create") || (embedded.defaultFieldPermissions ?? []).includes("SetOnCreate") || Object.values(embedded.fieldPermissions ?? {}).some((v) => Array.isArray(v) && v.includes("SetOnCreate"));
        const at = `access/${holder}/${target}.json`;
        if (reads && !embeddedGrants.includes("Read")) warn(where, `${field} holds embedded class ${target}, which ${at} doesn't let ${data.profileName} read: reads leave ${field} out`);
        else if (writes && !embeddedSets) warn(where, `${field} is writable but ${at} gives no SetOnCreate on ${target}'s fields (grant Create, e.g. ReadWrite): writes drop what is sent in ${field}, on update too`);
      }
    }

    for (const list of ["constraints", "updateConstraints", "deleteConstraints"]) {
      if (data[list] !== undefined && !Array.isArray(data[list])) { error(where, `${list} must be a list`); continue; }
      if (data[list]?.length && cls?.type === "Embedded") error(where, `${list} only apply to top-level classes`);
      let leafCount = 0;
      const checkCondition = (c, at, depth, inGroup) => {
        if (c && ["Or", "And"].includes(c.operator)) {
          if (c.fieldName !== undefined || c.value !== undefined) error(where, `${at}: an ${c.operator} group takes only operator and conditions, no fieldName or value`);
          if (!Array.isArray(c.conditions) || !c.conditions.length) { error(where, `${at}: an ${c.operator} group needs a non-empty conditions list`); return; }
          if (depth >= 4) error(where, `${at}: groups nest at most 4 deep`);
          for (const [j, g] of c.conditions.entries()) checkCondition(g, `${at}.conditions[${j}]`, depth + 1, true);
          return;
        }
        if (inGroup) leafCount++;
        if (!c?.fieldName || !c.operator) { error(where, `${at}: fieldName and operator are required (or an Or/And group with conditions)`); return; }
        if (inGroup && ["Exists", "Null"].includes(c.operator)) {
          // inside a group Exists/Null test a field of the class; a relation (a join) can't be part of an Or
          if (cls && !all[c.fieldName.split(".")[0]]) error(where, `${at}: ${c.operator} inside a group takes a field of ${data.fullObjectType}${relationsOf(cls, byName).includes(c.fieldName) ? `; ${c.fieldName} is a relation, and Exists on a relation can't be inside a group` : ""}`);
          if (list !== "constraints" && c.fieldName.includes(".")) error(where, `${at}: update and delete constraints take top-level fields only, not ${c.fieldName}`);
          if (c.value !== undefined && c.value !== true) error(where, `${at}: ${c.operator} takes no value`);
          return;
        }
        if (c.operator === "Null") {
          if (cls && !all[c.fieldName.split(".")[0]]) error(where, `${at}: ${data.fullObjectType} has no field ${c.fieldName}`);
          if (c.value !== undefined) error(where, `${at}: Null takes no value`);
          return;
        }
        if (c.operator === "Exists") {
          const relations = cls ? relationsOf(cls, byName) : null;
          if (relations && !relations.includes(c.fieldName)) error(where, `${at}: Exists takes a relation name; ${data.fullObjectType}'s relations: ${relations.join(", ") || "none (add a string foreign key)"}`);
          if (c.value !== undefined && c.value !== true) error(where, `${at}: Exists takes no value`);
          const relationPerm = data.relationPermissions?.[c.fieldName];
          if (Array.isArray(relationPerm) && !relationPerm.includes("Read")) error(where, `${at}: the relation ${c.fieldName} must stay readable`);
          return;
        }
        if (list !== "constraints" && c.fieldName.includes(".")) error(where, `${at}: update and delete constraints take top-level fields only, not ${c.fieldName}`);
        if (cls && !all[c.fieldName.split(".")[0]]) error(where, `${at}: ${data.fullObjectType} has no field ${c.fieldName}; add it to the class (e.g. ownerId, organizationId) first`);
        if (!OPERATORS.includes(c.operator)) error(where, `${at}: operator must be one of ${OPERATORS.join(", ")}`);
        const values = Array.isArray(c.value) ? c.value : [c.value];
        const isList = Array.isArray(c.value) || (typeof c.value === "string" && /"All\w+Ids"/.test(c.value));
        // a number field may be a flag field (BitwiseFlagField, made in the designer): Eq/Ne/In/Nin then take a set of flags
        const fieldType = cls ? all[c.fieldName.split(".")[0]]?.type : undefined;
        const maybeFlags = !cls || fieldType === "integer" || fieldType === "number";
        if (BITWISE_OPERATORS.includes(c.operator)) {
          const isMask = (v) => (Number.isInteger(v) && v >= 0) || (typeof v === "string" && v.trim() !== "");
          if (c.value === undefined || !values.length || !values.every(isMask)) error(where, `${at}: ${c.operator} takes a mask: a number, a list of numbers or "1, 4" (flag names on a flag field)`);
          if (cls && fieldType && !maybeFlags) error(where, `${at}: ${c.operator} needs a number field; ${c.fieldName} is ${fieldType}`);
        } else if (["In", "Nin"].includes(c.operator) && !isList) {
          if (maybeFlags && c.value !== undefined) warn(where, `${at}: ${c.operator} with a single value only works on a flag field (a set of flags, e.g. "Read, Update"); otherwise it takes a list (or an All*Ids context value)`);
          else error(where, `${at}: ${c.operator} takes a list (or an All*Ids context value)`);
        } else if (!["In", "Nin"].includes(c.operator) && isList) {
          if (maybeFlags && ["Eq", "Ne"].includes(c.operator) && Array.isArray(c.value)) warn(where, `${at}: ${c.operator} with a list only works on a flag field (has all / not all of the flags); otherwise use In or Nin`);
          else error(where, `${at}: ${c.operator} takes a single value; use In or Nin with a list`);
        }
        for (const v of values) {
          if (typeof v !== "string" || !v.includes("{{")) continue;
          const key = CONTEXT_VALUE.exec(v)?.groups?.key;
          if (!key) error(where, `${at}: "${v}" must be exactly {{context "Key"}}`);
          else if (!CONTEXT_KEYS.includes(key) && !key.startsWith("Claims.")) error(where, `${at}: unknown context key ${key}. Valid: ${CONTEXT_KEYS.join(", ")}, Claims.<name>`);
          else if (key.startsWith("Claims.") && !(key.slice(7) in (state.auth?.data?.calculatedClaims ?? {}))) warn(where, `${at}: claim ${key.slice(7)} isn't in auth.json calculatedClaims; it must be a claim the token already has`);
        }
      };
      for (const [i, c] of (data[list] ?? []).entries()) checkCondition(c, `${list}[${i}]`, 0, false);
      if (leafCount > 50) error(where, `${list}: groups hold at most 50 conditions in all (${leafCount})`);
    }
  }

  const actionsByName = new Map(state.actions.filter((a) => !a.data.$error).map((a) => [a.data.actionName, a.data]));
  for (const { file, data } of state.actionAccess) {
    const where = `access/actions/${basename(file)}`;
    if (data.$error) { error(where, data.$error); continue; }
    if (!data.fullObjectType || !data.actionName) { error(where, "fullObjectType and actionName are required"); continue; }
    if (basename(file) !== `${data.actionName}.json`) warn(where, `file name should be ${data.actionName}.json`);
    const own = checkProfileApp(where, data);
    const action = actionsByName.get(data.actionName);
    if (!action && own) warn(where, `action ${data.actionName} has no local manifest; it must already be registered`);
    else if (action && action.fullObjectType !== data.fullObjectType) error(where, `${data.actionName} is registered on ${action.fullObjectType}, not ${data.fullObjectType}`);
    if (!Array.isArray(data.profiles)) { error(where, "profiles is required (a list; [] leaves only the default profile)"); continue; }
    for (const p of data.profiles) {
      if (own && p.toLowerCase() === DEFAULT_PROFILE.toLowerCase()) warn(where, `${DEFAULT_PROFILE} always runs every action; no need to list it`);
      else if (!knownProfile(p)) warn(where, `profile ${p} has no local manifest; it must exist on the server (or be added there) before the class is used`);
    }
  }

  if (state.auth) {
    const where = "auth.json";
    const data = state.auth.data;
    if (data.$error) { error(where, data.$error); return; }
    const badProviders = badValues(data.providers, PROVIDERS);
    if (!badProviders || !data.providers.length) error(where, `providers is required: one or more of ${PROVIDERS.join(", ")}`);
    else if (badProviders.length) error(where, `unknown providers ${badProviders.join(", ")}. Valid: ${PROVIDERS.join(", ")}`);
    if (!SIGNUP.includes(data.signup)) error(where, `signup must be ${SIGNUP.join(" or ")}`);
    if (!data.signupProfile) error(where, "signupProfile is required");
    else if (!knownProfile(data.signupProfile)) warn(where, `signupProfile ${data.signupProfile} has no local manifest; it must exist on the server (or be added there) before the class is used`);
    else if (data.signup === "open" && data.signupProfile.toLowerCase() === DEFAULT_PROFILE.toLowerCase()) {
      warn(where, `open sign-up with ${DEFAULT_PROFILE} gives anyone who signs in full access; use a restricted profile`);
    }
    for (const provider of Object.keys(data.providerTenants ?? {})) {
      if (!(data.providers ?? []).includes(provider)) error(where, `providerTenants.${provider}: ${provider} isn't in providers`);
    }
    for (const [claim, expression] of Object.entries(data.calculatedClaims ?? {})) {
      if (!CLAIM_NAME.test(claim)) error(where, `calculatedClaims.${claim}: names are letters, digits and _, starting with a letter`);
      else if (RESERVED_CLAIMS.has(claim.toLowerCase()) || RESERVED_CLAIM_PREFIXES.some((p) => claim.toLowerCase().startsWith(p))) {
        error(where, `calculatedClaims.${claim} is a platform claim and can't be calculated; pick another name`);
      }
      if (typeof expression !== "string" || !expression.includes("{{")) { error(where, `calculatedClaims.${claim} must be a {{...}} expression`); continue; }
      for (const [, inner] of expression.matchAll(/{{(.*?)}}/g)) {
        if (!/^[_"\sa-zA-Z.|0-9?!]+$/.test(inner)) { error(where, `calculatedClaims.${claim}: only letters, digits, spaces and _ . | ? ! " can go between {{ and }}`); continue; }
        for (const token of inner.trim().split(/\s+/)) {
          if (token === "context") error(where, `calculatedClaims.${claim}: context isn't available; read Objects.User, Objects.Organization, Objects.Account or Object.ProfileId`);
          if (!token.includes(".") || token.startsWith('"') || /^\d/.test(token)) continue;
          const path = token.replace(/[?!]+$/, "");
          if (!CLAIM_PATH.test(path)) error(where, `calculatedClaims.${claim}: ${path} isn't available. Use Objects.User.<field>, Objects.Organization.<field>, Objects.Account.<field> or Object.ProfileId`);
        }
      }
    }
  }
}

const REF_PREFIX = "#/components/schemas/";

// Every $ref in a schema, with the path it was found at.
function schemaRefs(node, path = "schema", out = []) {
  if (!node || typeof node !== "object") return out;
  if (typeof node.$ref === "string") { out.push({ path, ref: node.$ref }); return out; }
  for (const [key, child] of Object.entries(node.properties ?? {})) schemaRefs(child, `${path}.properties.${key}`, out);
  if (node.items && typeof node.items === "object") schemaRefs(node.items, `${path}.items`, out);
  if (node.additionalProperties && typeof node.additionalProperties === "object") schemaRefs(node.additionalProperties, `${path}.additionalProperties`, out);
  return out;
}

// The class' own properties that hold an embedded class (a $ref, an array or dictionary of one, or an inline object, which
// add_object_class stores as <parent>.<property>), as [property, embedded class full name].
function embeddedFields(cls) {
  const out = [];
  for (const [key, child] of Object.entries(cls?.schema?.properties ?? {})) {
    const shape = child?.type === "array" ? child.items
      : child?.type === "object" && !child.properties && typeof child.additionalProperties === "object" ? child.additionalProperties
      : child;
    if (typeof shape?.$ref === "string" && shape.$ref.startsWith(REF_PREFIX)) out.push([key, shape.$ref.slice(REF_PREFIX.length)]);
    else if (shape?.type === "object" && shape.properties) out.push([key, `${cls.fullObjectType}.${key}`]);
  }
  return out;
}

// The manifest a class comes from: its own, or for an inline object's embedded class (<parent>.<property>) its parent's,
// which is the one whose changes can add fields to it.
function classOf(state, fullObjectType) {
  for (const { data } of state.classes) {
    if (data?.fullObjectType && inlineClassNames(data.schema, data.fullObjectType).includes(fullObjectType)) return data.fullObjectType;
  }
  return fullObjectType;
}

// A class outside the app's namespace (app.<name> and below): the MCP class tools refuse it, so it goes as a class draft
function isDraftClass(root, fullObjectType) {
  return Boolean(root && fullObjectType && fullObjectType !== root && !fullObjectType.startsWith(`${root}.`));
}

// add_object_class stores each inline object property as an embedded class named <parent>.<property>.
function inlineClassNames(node, parent, out = []) {
  for (const [key, child] of Object.entries(node?.properties ?? {})) {
    const shape = child?.type === "array" ? child.items
      : child?.type === "object" && !child.properties && typeof child.additionalProperties === "object" ? child.additionalProperties
      : child;
    if (shape?.type === "object" && shape.properties && !shape.$ref) {
      out.push(`${parent}.${key}`);
      inlineClassNames(shape, `${parent}.${key}`, out);
    }
  }
  return out;
}

// A discriminated class extends a base with a value of one of the base's own required string properties (discriminatorField,
// the same for every class of the base; the server infers it after the first one and adds the values to the field's enum),
// or of _t, the type field, which the base needn't declare (it gets it, required, with its first class).
function checkDiscriminator(cls, where, byName, error, warn) {
  const siblings = [...byName.values()].filter((other) => other !== cls && other.baseObjectType && other.baseObjectType === cls.baseObjectType);
  const field = cls.discriminatorField;
  const value = cls.discriminatorValue;
  if (field === undefined && value === undefined) {
    const used = siblings.find((other) => other.discriminatorValue !== undefined);
    if (used) error(where, `${used.fullObjectType} extends ${cls.baseObjectType} with a discriminator: set discriminatorField and discriminatorValue here too`);
    return;
  }
  if (typeof value !== "string" || !value) { error(where, "discriminatorValue must be a non-empty string"); return; }
  if (typeof field !== "string" || !field) { error(where, "discriminatorField must name the base's property that holds discriminatorValue"); return; }
  if (!cls.baseObjectType) { error(where, "discriminatorField and discriminatorValue need a baseObjectType"); return; }
  if (cls.schema?.properties?.[field]) error(where, `"${field}" comes from ${cls.baseObjectType}; leave it out of this schema`);
  for (const other of siblings) {
    if (other.discriminatorField !== undefined && other.discriminatorField !== field) error(where, `${other.fullObjectType} uses discriminatorField "${other.discriminatorField}"; every class of ${cls.baseObjectType} must use the same one`);
    if (other.discriminatorValue === value) error(where, `${other.fullObjectType} already uses ${field} = "${value}"`);
  }
  const base = byName.get(cls.baseObjectType);
  if (!base) return; // the base exists only on the server, which checks the rest
  if (base.type !== cls.type) error(where, `${base.fullObjectType} is ${base.type}: a discriminated class must have its base's type`);
  const prop = base.schema?.properties?.[field];
  const typeField = field === "_t";
  if (!prop) { if (!typeField) error(where, `discriminatorField "${field}" must be one of ${base.fullObjectType}'s own properties (or _t, the type field)`); }
  else {
    if (field === "_id" || prop.type !== "string") error(where, `discriminatorField "${field}" must be a string property of ${base.fullObjectType}`);
    if (!(base.schema.required ?? []).includes(field)) {
      if (!typeField) error(where, `discriminatorField "${field}" must be listed in ${base.fullObjectType}'s required`);
      else warn(where, `${base.fullObjectType} declares _t without listing it in required, so it stays optional (refused if the base is abstract)`);
    }
    if (base.type === "TopLevel" && !(base.indexedFields ?? []).includes(field)) warn(where, `${base.fullObjectType}'s "${field}" is usually worth indexing`);
  }
}

// The relations add_object_class creates: one per string foreign key, named relationName when the foreign key has one.
// Mirrors add_object_class for a new relation without it: named after the referenced class without its namespace (Project),
// or, when another reference reaches a class with that name or the name is taken, after the field without Id (project), then
// with a Relation suffix. Taken = fields and relations of the class and its base classes, ignoring case (base classes come
// first, so a class extending this one can't add a field named like one of these relations; the server refuses it).
// The server keeps the name an existing relation already has, so a manifest records it in relationName.
function relationsOf(cls, byName, seen = new Set()) {
  if (cls?.fullObjectType) seen.add(cls.fullObjectType);
  const props = cls?.schema?.properties ?? {};
  const refs = (cls?.foreignKeys ?? []).filter((fk) => !fk.dictionaryPart && foreignKeyShape(props[fk.localFieldName]) === "reference");
  const base = cls?.baseObjectType && !seen.has(cls.baseObjectType) ? byName.get(cls.baseObjectType) : null;
  const inherited = base ? relationsOf(base, byName, seen) : [];
  const taken = new Set([...Object.keys(props), ...inherited].map((x) => x.toLowerCase()));
  for (let b = base, guard = new Set(); b && !guard.has(b.fullObjectType); b = byName.get(b.baseObjectType)) {
    guard.add(b.fullObjectType);
    for (const f of Object.keys(b.schema?.properties ?? {})) taken.add(f.toLowerCase());
  }
  const short = (target) => (target ?? "").split(".").at(-1);
  const shared = (name) => refs.filter((fk) => short(fk.referenceObjectType) === name).length > 1;
  for (const fk of refs) if (fk.relationName) taken.add(fk.relationName.toLowerCase());
  const own = refs.map((fk) => {
    if (fk.relationName) return fk.relationName;
    const field = fk.localFieldName;
    let stem = field.length > 2 && field.endsWith("Id") ? field.slice(0, -2).replace(/_+$/, "") : field;
    if (!stem) stem = field;
    const name = short(fk.referenceObjectType);
    const candidates = shared(name) ? [stem, `${stem}Relation`] : [name, stem, `${stem}Relation`];
    let picked = candidates.find((c) => !taken.has(c.toLowerCase()));
    for (let i = 2; !picked; i++) if (!taken.has(`${stem}Relation${i}`.toLowerCase())) picked = `${stem}Relation${i}`;
    taken.add(picked.toLowerCase());
    return picked;
  });
  return [...inherited, ...own];
}

// Relation names are path segments next to field names (Project|name), so the server refuses a relationName, or a property,
// that matches a field or another relation of the class, its base classes or the classes extending it (ignoring case)
function checkRelationNames(cls, where, classes, byName, error) {
  const props = cls.schema?.properties ?? {};
  const owners = new Map();
  const own = (name, owner) => { if (!owners.has(name.toLowerCase())) owners.set(name.toLowerCase(), owner); };
  for (const f of Object.keys(props)) own(f, `a property of ${cls.fullObjectType}`);
  const base = cls.baseObjectType ? byName.get(cls.baseObjectType) : null;
  for (let b = base, guard = new Set(); b && !guard.has(b.fullObjectType); b = byName.get(b.baseObjectType)) {
    guard.add(b.fullObjectType);
    for (const f of Object.keys(b.schema?.properties ?? {})) own(f, `a property of its base class ${b.fullObjectType}`);
  }
  const baseRelations = base ? relationsOf(base, byName) : [];
  for (const r of baseRelations) own(r, `a relation of its base class ${base.fullObjectType}`);

  // classes extending this one, directly or through another
  const descendants = [];
  for (let level = [cls.fullObjectType], guard = new Set(level); level.length;) {
    const next = classes.filter((c) => level.includes(c.baseObjectType) && !guard.has(c.fullObjectType));
    for (const c of next) { guard.add(c.fullObjectType); descendants.push(c); }
    level = next.map((c) => c.fullObjectType);
  }
  // a descendant's own relations: what it adds after the ones it inherits
  const ownRelations = (d) => relationsOf(d, byName).slice(relationsOf(byName.get(d.baseObjectType), byName).length);
  for (const d of descendants) {
    for (const f of Object.keys(d.schema?.properties ?? {})) own(f, `a property of ${d.fullObjectType}, which extends it`);
    for (const r of ownRelations(d)) own(r, `a relation of ${d.fullObjectType}, which extends it`);
  }

  // a property can't take the name of a relation of its base class or of a class extending it
  for (const field of Object.keys(props)) {
    const lower = field.toLowerCase();
    if (baseRelations.some((r) => r.toLowerCase() === lower)) error(where, `${field} matches a relation of the base class ${base.fullObjectType}; rename the property`);
    for (const d of descendants) {
      if (ownRelations(d).some((r) => r.toLowerCase() === lower)) error(where, `${field} matches a relation of ${d.fullObjectType}, which extends this class; rename the property or give that relation another relationName`);
    }
  }

  const names = new Set();
  for (const fk of cls.foreignKeys ?? []) {
    if (fk.relationName === undefined || fk.relationName === null) continue;
    const at = `foreign key "${fk.localFieldName}"`;
    if (typeof fk.relationName !== "string" || !RELATION_NAME.test(fk.relationName)) { error(where, `${at}: relationName must start with a letter and have only letters, digits and _`); continue; }
    if (fk.dictionaryPart || foreignKeyShape(props[fk.localFieldName]) !== "reference") { error(where, `${at}: only a string foreign key has a relation; leave relationName out`); continue; }
    const lower = fk.relationName.toLowerCase();
    if (owners.has(lower)) error(where, `${at}: relationName ${fk.relationName} is ${owners.get(lower)}; relation names can't match a field or another relation`);
    else if (names.has(lower)) error(where, `${at}: relationName ${fk.relationName} is already another relation's name`);
    names.add(lower);
  }
}

function foreignKeyShape(prop) {
  if (prop?.type === "string" && !prop.enum) return "reference";
  if (prop?.type === "array" && prop.items?.type === "string" && !prop.items.enum) return "multi";
  if (prop?.type === "object" && !prop.properties && prop.additionalProperties?.type === "string") return "dictionary";
  return null;
}

// A foreign key's optional criteria limit the records the field can pick: conditions on the referenced class' fields,
// ANDed, no groups. The server doesn't check the field names (the target may be a platform class), so neither does this.
const FOREIGN_KEY_CRITERIA_OPERATORS = ["Eq", "Ne", "Gt", "Gte", "Lt", "Lte", "In", "Nin", "Exists", "Null"];
function checkForeignKeyCriteria(fk, field, where, error) {
  if (fk.criteria === undefined || fk.criteria === null) return;
  const at = `foreign key "${field}" criteria`;
  if (!Array.isArray(fk.criteria)) { error(where, `${at} must be a list of { fieldName, operator, value }`); return; }
  fk.criteria.forEach((c, i) => {
    if (!c || typeof c !== "object" || Array.isArray(c)) { error(where, `${at}[${i}] must be { fieldName, operator, value }`); return; }
    if (["Or", "And"].includes(c.operator) || c.conditions) { error(where, `${at}[${i}]: foreign key criteria have no Or/And groups, only conditions (ANDed); a group set in the designer is read only and can't be sent through MCP`); return; }
    if (typeof c.fieldName !== "string" || !c.fieldName) error(where, `${at}[${i}]: fieldName is required (a field of ${fk.referenceObjectType}, case sensitive)`);
    if (!FOREIGN_KEY_CRITERIA_OPERATORS.includes(c.operator)) error(where, `${at}[${i}]: operator must be one of ${FOREIGN_KEY_CRITERIA_OPERATORS.join(", ")}`);
    else if (["In", "Nin"].includes(c.operator) && !Array.isArray(c.value)) error(where, `${at}[${i}]: ${c.operator} takes a list value`);
  });
}

// Mirrors add_object_class: every property that holds ids of other records is a foreign key of the right shape,
// pointing at a top-level class and at _id or one of its fields.
function checkForeignKeys(cls, propsOf, where, byName, error, warn) {
  // the server looks the field up among the class' own properties, and the target's field among all of its
  const props = cls.schema?.properties ?? {};
  const seen = new Set();
  const declared = new Set();
  for (const fk of cls.foreignKeys ?? []) {
    const field = fk.localFieldName;
    const part = fk.dictionaryPart;
    declared.add(field);
    if (seen.has(`${field}|${part ?? ""}`)) error(where, `foreign key field "${field}" is listed more than once`);
    seen.add(`${field}|${part ?? ""}`);
    if (part !== undefined && part !== null && !["key", "value"].includes(part)) error(where, `foreign key "${field}": dictionaryPart must be "key" or "value"`);
    if (!fk.referenceObjectType || !fk.referenceFieldName) error(where, "foreign keys need referenceObjectType and referenceFieldName");
    checkForeignKeyCriteria(fk, field, where, error);

    const prop = props[field];
    if (!prop) { error(where, `foreign key field "${field}" is not one of the class' own properties`); continue; }
    if (field === "_id") { error(where, "_id is the record's own id and can't be a foreign key"); continue; }
    const shape = foreignKeyShape(prop);
    if (!shape) error(where, `foreign key field "${field}" can't hold ids: use a string, an array of strings, or a dictionary of strings`);
    else if (shape === "dictionary" && !part) error(where, `foreign key field "${field}" is a dictionary: set dictionaryPart to "key" (its keys are the ids) or "value"`);
    else if (shape !== "dictionary" && part) error(where, `foreign key field "${field}" is not a dictionary of strings: leave dictionaryPart out`);

    const target = fk.referenceObjectType === cls.fullObjectType ? cls : byName.get(fk.referenceObjectType);
    if (!fk.referenceObjectType) continue;
    if (!target) {
      if (fk.referenceObjectType.startsWith("app.")) warn(where, `foreign key target ${fk.referenceObjectType} has no local manifest; it must exist on the server (or be added there) before the class is used`);
    } else if (target.type === "Embedded") {
      error(where, `foreign key "${field}" points at ${fk.referenceObjectType}, an embedded class; only top-level classes can be referenced`);
    } else if (fk.referenceFieldName && fk.referenceFieldName !== "_id" && !propsOf(target)[fk.referenceFieldName]) {
      error(where, `foreign key "${field}" points at ${fk.referenceObjectType}.${fk.referenceFieldName}, which is not one of its properties`);
    }
    if (cls.type === "TopLevel" && shape !== "dictionary" && !(cls.indexedFields ?? []).includes(field)) warn(where, `reference field "${field}" is usually worth indexing`);
  }

  // ids left as plain strings: the server stores them as text with no link to the class they point at
  for (const [field, prop] of Object.entries(cls.schema?.properties ?? {})) {
    if (field === "_id" || declared.has(field)) continue;
    const isId = (prop?.type === "string" && prop.format === "uuid" && field.endsWith("Id")) ||
      (prop?.type === "array" && prop.items?.type === "string" && prop.items.format === "uuid" && field.endsWith("Ids"));
    if (isId) warn(where, `"${field}" looks like it holds ids of another class; if it does, add it to foreignKeys so it becomes a reference field (user ids stay plain)`);
  }
}

// Classes a class needs registered before it: its base class, the classes it embeds by $ref, and the classes its foreign keys point at.
function classDependencies(cls) {
  const deps = schemaRefs(cls.schema)
    .filter(({ ref }) => ref.startsWith(REF_PREFIX))
    .map(({ ref }) => ref.slice(REF_PREFIX.length));
  if (cls.baseObjectType) deps.push(cls.baseObjectType);
  for (const fk of cls.foreignKeys ?? []) if (fk.referenceObjectType && fk.referenceObjectType !== cls.fullObjectType) deps.push(fk.referenceObjectType);
  return deps;
}

const ADDRESS_PARTS = ["city", "state", "country", "postalCode", "location", "county"];

function checkSchemaNode(node, path, where, error, warn, isRoot = false) {
  if (!node || typeof node !== "object") return;
  // A $ref points at another manifest; its docs and shape are checked there. title/description next to it label the field.
  if (node.$ref) return;
  if ((node.anyOf?.length ?? 0) > 1 || (node.oneOf?.length ?? 0) > 1) error(where, `${path}: anyOf/oneOf with several branches is not supported`);
  if (["byte", "binary"].includes(node.format)) error(where, `${path}: format ${node.format} is not supported`);
  // address fields: x-address names the siblings a picked address fills (server: AddressSchema)
  if (node["x-address"] !== undefined) {
    const x = node["x-address"];
    if (node.format !== "address" || node.type !== "string") error(where, `${path}: x-address only goes on a string with format address`);
    if (!x || typeof x !== "object" || Array.isArray(x)) error(where, `${path}: x-address must be an object of field names`);
    else {
      for (const [key, value] of Object.entries(x)) {
        if (!ADDRESS_PARTS.includes(key)) error(where, `${path}: x-address.${key} is not one of ${ADDRESS_PARTS.join(", ")}`);
        else if (typeof value !== "string") error(where, `${path}: x-address.${key} must be a field name ("" fills nothing)`);
      }
    }
  }
  // Root and properties feed the OpenAPI surface directly, so missing docs there are errors.
  const documented = isRoot || path.split(".").at(-2) === "properties";
  if (!node.title) (documented ? error : warn)(where, `${path}: title is required`);
  if (!node.description) (documented ? error : warn)(where, `${path}: description is required`);
  if (documented && node.examples === undefined && node.example === undefined) warn(where, `${path}: add examples`);
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    checkSchemaNode(child, `${path}.properties.${key}`, where, error, warn);
  }
  if (node.items && typeof node.items === "object" && node.items.type === "object") {
    checkSchemaNode(node.items, `${path}.items`, where, error, warn);
  }
  if (node.additionalProperties && typeof node.additionalProperties === "object" && node.additionalProperties.type === "object") {
    checkSchemaNode(node.additionalProperties, `${path}.additionalProperties`, where, error, warn);
  }
}

// ---------------------------------------------------------------- diff

function diff(state) {
  const items = [];
  const { ledger } = state;
  if (state.app && !state.app.$error) {
    items.push({ kind: "app", name: state.app.name, state: ledger.app?.name === state.app.name ? "applied" : "new" });
  }
  for (const { data } of state.classes) {
    if (data.$error || !data.fullObjectType) continue;
    const prev = ledger.classes[data.fullObjectType];
    items.push({ kind: "class", name: data.fullObjectType, hash: hashJson(data), state: !prev ? "new" : prev.hash === hashJson(data) ? "applied" : "changed" });
  }
  for (const { data } of state.actions) {
    if (data.$error || !data.actionName) continue;
    const prev = ledger.actions[data.actionName];
    const h = hashJson(actionArgs(data));
    items.push({ kind: "action", name: data.actionName, hash: h, fullObjectType: data.fullObjectType, state: !prev ? "new" : prev.hash === h ? "applied" : "changed" });
  }
  // an action whose manifest was deleted is removed from the app (remove_action: no profile can run it; register_action brings it back)
  for (const [name, prev] of Object.entries(ledger.actions)) {
    if (!state.actions.some((a) => !a.data.$error && a.data.actionName === name)) items.push({ kind: "action", name, fullObjectType: prev.fullObjectType, state: "removed" });
  }
  for (const script of state.scripts) {
    const prev = ledger.scripts[script.name];
    const action = state.actions.find((a) => !a.data.$error && a.data.actionName === script.name)?.data;
    const h = scriptHash(script.text, action);
    items.push({ kind: "script", name: script.name, hash: h, state: !prev ? "new" : prev.hash === h ? "applied" : "changed" });
  }
  for (const shared of state.shared) {
    const prev = ledger.sharedScripts[shared.name];
    const h = sharedHash(shared);
    items.push({ kind: "shared-script", name: shared.name, hash: h, state: !prev ? "new" : prev.hash === h ? "applied" : "changed" });
  }
  for (const event of state.events) {
    if (!event.fullObjectType) continue;
    const prev = ledger.eventScripts[event.name];
    const h = eventHash(event);
    items.push({ kind: "event-script", name: event.name, hash: h, state: !prev ? "new" : prev.hash === h ? "applied" : "changed" });
  }
  // a class event script whose file was deleted is removed from the server too
  for (const name of Object.keys(ledger.eventScripts)) {
    if (!state.events.some((e) => e.name === name)) items.push({ kind: "event-script", name, state: "removed" });
  }
  const manifestItem = (kind, name, data, prev) => ({ kind, name, hash: hashJson(data), state: !prev ? "new" : prev.hash === hashJson(data) ? "applied" : "changed" });
  for (const { data } of state.profiles) {
    if (data.$error || !data.profileName) continue;
    items.push(manifestItem("profile", data.profileName, data, ledger.profiles[data.profileName]));
  }
  // Replacing a class can add fields the profile has no entry for (hidden), so access is applied again
  // whenever its class changed since the access was applied (the ledger keeps the class hash it was applied against).
  const changedClasses = new Set(items.filter((i) => i.kind === "class" && i.state === "changed").map((i) => i.name));
  for (const { data } of state.access) {
    if (data.$error || !data.profileName || !data.fullObjectType) continue;
    const prev = ledger.access[accessName(data)];
    const item = manifestItem("access", accessName(data), data, prev);
    const cls = classOf(state, data.fullObjectType);
    const classMoved = changedClasses.has(cls) || prev?.classHash !== ledger.classes[cls]?.hash;
    if (item.state === "applied" && classMoved) item.state = "recheck";
    items.push(item);
  }
  for (const { data } of state.actionAccess) {
    if (data.$error || !data.actionName) continue;
    items.push(manifestItem("action-access", data.actionName, data, ledger.actionAccess[data.actionName]));
  }
  for (const { data } of state.webhooks) {
    if (data.$error || !data.name) continue;
    items.push(manifestItem("webhook", data.name, data, ledger.webhooks[data.name]));
  }
  // a webhook whose manifest was deleted is removed from the server too (its event class and events stay)
  for (const name of Object.keys(ledger.webhooks)) {
    if (!state.webhooks.some((w) => !w.data.$error && w.data.name === name)) items.push({ kind: "webhook", name, state: "removed" });
  }
  for (const { data } of state.assistants) {
    if (data.$error || !data.name) continue;
    items.push(manifestItem("assistant", data.name, data, ledger.assistants[data.name]));
  }
  for (const name of Object.keys(ledger.assistants)) {
    if (!state.assistants.some((a) => !a.data.$error && a.data.name === name)) items.push({ kind: "assistant", name, state: "removed" });
  }
  for (const { data } of state.network) {
    if (data.$error || !data.name) continue;
    items.push({ ...manifestItem("network-policy", data.name, data, ledger.networkPolicies[data.name]), scripts: data.scripts ?? [] });
  }
  // a policy whose file was deleted: its scripts lose their network access (there is no tool to delete the policy itself)
  for (const name of Object.keys(ledger.networkPolicies)) {
    if (!state.network.some((n) => n.data.name === name)) items.push({ kind: "network-policy", name, state: "removed", scripts: [] });
  }
  for (const { data } of state.plugins) {
    if (data.$error || !data.name) continue;
    items.push(manifestItem("plugin", data.name, data, ledger.plugins[data.name]));
  }
  // a plugin whose manifest was deleted is removed from the app (refused while a script still imports it)
  for (const name of Object.keys(ledger.plugins)) {
    if (!state.plugins.some((p) => !p.data.$error && p.data.name === name)) items.push({ kind: "plugin", name, state: "removed" });
  }
  if (state.auth && !state.auth.data.$error) items.push(manifestItem("auth", "auth", state.auth.data, ledger.auth));
  return items;
}

function plan(state) {
  const items = diff(state);
  const appName = state.app?.name;
  const calls = [];
  const blocked = [];
  const app = items.find((i) => i.kind === "app");
  if (app?.state === "new") {
    const clientId = state.app.clientId ? { clientId: state.app.clientId } : {};
    const copyAccessFrom = state.app.copyAccessFrom ? { copyAccessFrom: state.app.copyAccessFrom } : {};
    calls.push({ tool: "init_app", record: ["app", appName], args: { appName, appTitle: state.app.title, appDescription: state.app.description, ...clientId, ...copyAccessFrom } });
  }
  const pending = (kind) => items.filter((i) => i.kind === kind && i.state !== "applied");
  for (const item of profileOrder(pending("profile"), state)) {
    const { profileName, description, inheritsFrom } = strip(state.profiles.find((p) => p.data.profileName === item.name).data);
    calls.push({ tool: item.state === "new" ? "add_profile" : "replace_profile", record: ["profile", item.name], args: { appName, profileName, description, ...(inheritsFrom?.length ? { inheritsFrom } : {}) } });
  }
  // the server saves a class whose base, embedded classes or foreign key targets don't exist yet (it lists them as missing
  // references), so every class goes in one call, in any order or in parallel; dependency order keeps the missing ones rare
  const classItems = items.filter((i) => i.kind === "class");
  // class drafts sent in this plan: the classes that use them can be saved, but can't be used until the user applies them
  const drafted = new Set();
  for (const item of dependencyOrder(classItems, state)) {
    if (item.state !== "new" && item.state !== "changed") continue;
    const { data } = state.classes.find((c) => c.data.fullObjectType === item.name);
    const { fullObjectType, type, baseObjectType, discriminatorField, discriminatorValue, indexedFields, foreignKeys, schema, isFullTextSearchable, aliases, collectionName, databaseName } = strip(data);
    const args = { appName, fullObjectType, type, ...(baseObjectType ? { baseObjectType } : {}), ...(discriminatorField ? { discriminatorField } : {}), ...(discriminatorValue ? { discriminatorValue } : {}), indexedFields, ...(foreignKeys?.length ? { foreignKeys } : {}), schema, ...(typeof isFullTextSearchable === "boolean" ? { isFullTextSearchable } : {}), ...(Array.isArray(aliases) ? { aliases } : {}) };
    const usesDrafts = [...new Set([baseObjectType, ...(foreignKeys ?? []).map((fk) => fk.referenceObjectType), ...embeddedFields(data).map(([, target]) => target)])]
      .filter((target) => target && target !== item.name && drafted.has(target));
    const waitNote = usesDrafts.length ? `uses ${usesDrafts.join(", ")}, sent as class draft(s): the server saves it with missing references, and it can't be used until the user applies them` : null;
    if (isDraftClass(appName && `app.${appName}`, item.name)) {
      // outside the app: only proposed, the class changes when the user applies the draft in the designer
      // a draft may start or join its base's discriminator (the base may be another draft); replace_class_draft needs the
      // stored base and value again, since drafts can't change them
      const draftArgs = { ...args, ...(collectionName != null ? { collectionName } : {}), ...(databaseName != null ? { databaseName } : {}) };
      const applyFirst = baseObjectType && drafted.has(baseObjectType) ? `; apply the ${baseObjectType} draft first (Apply refuses a base that doesn't exist)` : "";
      const literal = item.state === "new" ? "" : ". A literal replacement: it removes the fields and relations the manifest doesn't have. If the class is also changed elsewhere, send only your change with update_class_draft instead";
      const note = `a class draft: nothing changes until the user applies it in the BootstrApp designer (Object Type Drafts, Design, Apply). Record it only once get_class_drafts no longer lists it${applyFirst}${waitNote ? `; it ${waitNote}` : ""}${literal}`;
      calls.push({ tool: item.state === "new" ? "add_class_draft" : "replace_class_draft", record: null, recordAfterApply: ["class", item.name], note, args: draftArgs });
      drafted.add(item.name);
    } else {
      calls.push({ tool: item.state === "new" ? "add_object_class" : "replace_object_class", record: ["class", item.name], ...(waitNote ? { note: `it ${waitNote}` } : {}), args });
    }
  }
  for (const item of pending("access")) {
    const { data } = state.access.find((a) => accessName(a.data) === item.name);
    if (!data.fullObjectType?.startsWith("app.")) {
      // no app owns the class (system.* included): its access is only proposed, as a class draft the user applies in the designer
      const note = `access to a class no app owns, proposed as a class draft: nothing changes until the user applies it in the BootstrApp designer (Object Type Drafts, Design, Apply). Record it only once get_class_drafts no longer lists ${data.fullObjectType}; send it after any replace_class_draft for that class, which starts again from the stored class`;
      calls.push({ tool: "replace_class_access_draft", record: null, recordAfterApply: ["access", item.name], note, args: strip(data) });
      continue;
    }
    calls.push({ tool: "replace_class_access", record: ["access", item.name], args: strip(data) });
  }
  const registered = new Set();
  for (const item of items.filter((i) => i.kind === "action")) {
    if (item.state === "removed") {
      // ledgers written before the class was recorded with the action don't know it
      const fullObjectType = item.fullObjectType ?? "<the action's class: get_actions on the app's classes>";
      const note = `${item.fullObjectType ? "" : "applied.json doesn't record its class; find it first. "}Removing it also drops its script and action access from applied.json`;
      const external = item.fullObjectType && isDraftClass(appName && `app.${appName}`, item.fullObjectType) ? { appName } : {};
      calls.push({ tool: "remove_action", record: ["action", item.name], note, args: { fullObjectType, actionName: item.name, ...external } });
      continue;
    }
    const { data } = state.actions.find((a) => a.data.actionName === item.name);
    if (item.state === "new" || item.state === "changed") {
      calls.push({ tool: item.state === "new" ? "register_action" : "replace_action", record: ["action", item.name], args: actionArgs(data) });
    }
    registered.add(item.name);
  }
  for (const item of pending("action-access")) {
    const { data } = state.actionAccess.find((a) => a.data.actionName === item.name);
    calls.push({ tool: "replace_action_access", record: ["action-access", item.name], args: strip(data) });
  }
  // plugins before the scripts that import them: saving a script that imports a plugin the app hasn't added fails
  // add_plugin returns the plugin's setup and what is still pending for the app: follow it
  for (const item of pending("plugin").filter((i) => i.state !== "removed")) {
    const { data } = state.plugins.find((p) => p.data.name === item.name);
    calls.push({ tool: "add_plugin", record: ["plugin", item.name], args: { appName, name: item.name, ...(data.settings ? { settings: data.settings } : {}) } });
  }
  // shared scripts before the scripts that call them: a script is checked against what the server has when it is saved
  for (const item of sharedOrder(pending("shared-script"), state)) {
    const shared = state.shared.find((s) => s.name === item.name);
    if (!shared.data || shared.data.$error || shared.text === null) {
      blocked.push({ kind: "shared-script", name: item.name, reason: shared.text === null ? `no script (shared/${item.name}.ts)` : `no manifest (shared/${item.name}.json)` });
      continue;
    }
    const { scriptName, description, inputObjectType, outputObjectType, profiles } = strip(shared.data);
    calls.push({
      tool: "replace_script",
      record: ["shared-script", item.name],
      ...(item.state === "changed" ? { note: "if its classes changed, run validate_action_scripts afterwards to find the callers it broke" } : {}),
      args: { appName, scriptName, script: `<contents of ${join(dir, "shared", `${item.name}.ts`)}>`, description, ...(inputObjectType ? { inputObjectType } : {}), ...(outputObjectType ? { outputObjectType } : {}), ...(profiles?.length ? { profiles } : {}) },
    });
  }
  for (const item of items.filter((i) => i.kind === "script" && i.state !== "applied")) {
    const action = state.actions.find((a) => a.data.actionName === item.name)?.data;
    if (!action || !registered.has(item.name)) {
      blocked.push({ kind: "script", name: item.name, reason: "no action manifest for this script" });
      continue;
    }
    calls.push({ tool: "replace_action_script", record: ["script", item.name], args: { fullObjectType: action.fullObjectType, ...(action.appName ? { appName: action.appName } : {}), actionName: item.name, actionScript: `<contents of ${join(dir, "scripts", `${item.name}.ts`)}>`, elevated: action.elevated === true, ...(action.runAsProfile ? { profile: action.runAsProfile } : {}), ...(action.timeoutSeconds !== undefined ? { timeoutSeconds: action.timeoutSeconds } : {}) } });
  }
  // after the body classes, before the event scripts: replace_webhook makes the event class a script runs on
  for (const item of pending("webhook")) {
    if (item.state === "removed") {
      calls.push({ tool: "remove_webhook", record: ["webhook", item.name], args: { appName, name: item.name } });
      continue;
    }
    const args = { appName, ...strip(state.webhooks.find((w) => w.data.name === item.name).data) };
    const env = [...new Set((args.auth ?? []).flatMap((step) => WEBHOOK_SECRETS.map((f) => ENV_VALUE.exec(step?.[f] ?? "")?.groups.name).filter(Boolean)))];
    calls.push({
      tool: "replace_webhook",
      record: ["webhook", item.name],
      ...(env.length ? { note: `replace \${env:...} with the values of ${env.join(", ")} from .env; never print them` } : {}),
      args,
    });
  }
  // after the classes (an assistant's responseClass) and profiles
  for (const item of pending("assistant")) {
    if (item.state === "removed") {
      calls.push({ tool: "remove_assistant", record: ["assistant", item.name], args: { appName, name: item.name } });
      continue;
    }
    const { name, ...assistant } = strip(state.assistants.find((a) => a.data.name === item.name).data);
    calls.push({ tool: "replace_assistant", record: ["assistant", item.name], args: { appName, name, assistant } });
  }
  for (const item of pending("event-script")) {
    const { cls, event, script } = EVENT_FILE.exec(item.name).groups;
    const args = { fullObjectType: cls, classEvent: CLASS_EVENTS[event], scriptName: script };
    if (item.state === "removed") {
      calls.push({ tool: "remove_class_event_script", record: ["event-script", item.name], args });
      continue;
    }
    const runAsProfile = state.events.find((e) => e.name === item.name)?.data?.runAsProfile;
    calls.push({ tool: "replace_class_event_script", record: ["event-script", item.name], args: { ...args, script: `<contents of ${join(dir, "events", `${item.name}.ts`)}>`, ...(runAsProfile ? { profile: runAsProfile } : {}) } });
  }
  // after the scripts: removing a plugin is refused while a script still imports it
  for (const item of pending("plugin").filter((i) => i.state === "removed")) {
    calls.push({ tool: "remove_plugin", record: ["plugin", item.name], args: { appName, name: item.name } });
  }
  // after the scripts: a script has to exist to be pointed at a policy (replacing a script keeps its policy)
  const listed = new Set(state.network.flatMap((n) => (n.data.$error ? [] : n.data.scripts ?? [])));
  for (const item of pending("network-policy")) {
    const group = [];
    if (item.state !== "removed") {
      const { name, description, rules } = strip(state.network.find((n) => n.data.name === item.name).data);
      const id = state.ledger.networkPolicies[item.name]?.id;
      group.push({ tool: "replace_network_policy", args: { appName, name, rules, ...(description ? { description } : {}), ...(id ? { id } : {}) } });
      for (const script of item.scripts) group.push({ tool: "set_script_network_policy", args: { appName, script, networkPolicyId: POLICY_ID } });
    }
    // scripts it no longer lists (and no other policy does) lose their network access
    for (const script of state.ledger.networkPolicies[item.name]?.scripts ?? []) {
      if (!item.scripts.includes(script) && !listed.has(script)) group.push({ tool: "set_script_network_policy", args: { appName, script, networkPolicyId: "" } });
    }
    if (!group.length) group.push({ tool: "(none)", args: {}, note: "nothing to call on the server; record it" });
    const recordNote = item.state === "removed" ? undefined : `record with --id ${POLICY_ID}`;
    group.forEach((call, i) => {
      const last = i === group.length - 1;
      const note = last ? recordNote : `part of network policy ${item.name}; recorded with its last call`;
      calls.push({ ...call, record: last ? ["network-policy", item.name] : null, ...(note ? { note } : {}) });
    });
  }
  for (const item of pending("auth")) {
    calls.push({ tool: "replace_app_auth", record: ["auth", "auth"], args: { appName, ...strip(state.auth.data) } });
  }
  return { calls, blocked };
}

// Profiles a profile inherits from go first.
function profileOrder(profileItems, state) {
  const byName = new Map(profileItems.map((i) => [i.name, i]));
  const ordered = [];
  const seen = new Set();
  const visit = (item) => {
    if (seen.has(item.name)) return;
    seen.add(item.name);
    const data = state.profiles.find((p) => p.data.profileName === item.name)?.data;
    for (const parent of data?.inheritsFrom ?? []) if (byName.has(parent)) visit(byName.get(parent));
    ordered.push(item);
  };
  profileItems.forEach(visit);
  return ordered;
}

// Shared scripts another one calls go first (scripts that call each other can't both be new: save one without the call first).
function sharedOrder(sharedItems, state) {
  const byName = new Map(sharedItems.map((i) => [i.name, i]));
  const ordered = [];
  const visiting = new Set();
  const done = new Set();
  const visit = (item) => {
    if (done.has(item.name) || visiting.has(item.name)) return;
    visiting.add(item.name);
    const text = state.shared.find((s) => s.name === item.name)?.text;
    for (const dep of sharedCalls(text, state.app?.name)) if (dep !== item.name && byName.has(dep)) visit(byName.get(dep));
    visiting.delete(item.name);
    done.add(item.name);
    ordered.push(item);
  };
  sharedItems.forEach(visit);
  return ordered;
}

// Base classes and $ref'd embedded classes go before the classes that use them.
function dependencyOrder(classItems, state) {
  const byName = new Map(classItems.map((i) => [i.name, i]));
  const ordered = [];
  const visiting = new Set();
  const done = new Set();
  const visit = (item) => {
    if (done.has(item.name) || visiting.has(item.name)) return;
    visiting.add(item.name);
    const data = state.classes.find((c) => c.data.fullObjectType === item.name)?.data;
    for (const dep of data ? classDependencies(data) : []) if (byName.has(dep)) visit(byName.get(dep));
    visiting.delete(item.name);
    done.add(item.name);
    ordered.push(item);
  };
  classItems.forEach(visit);
  return ordered;
}

function record(state, kind, names) {
  const { ledger } = state;
  const now = new Date().toISOString();
  const items = diff(state);
  for (const name of names) {
    if (kind === "app") {
      ledger.app = { name, appliedAt: now };
      continue;
    }
    const item = items.find((i) => i.kind === kind && i.name === name);
    if (!item) fail(`no local ${kind} named ${name}`);
    if (kind === "auth") ledger.auth = { hash: item.hash, appliedAt: now };
    else if (item.state === "removed") {
      delete ledger[KINDS[kind]][name];
      // a removed action's script and access go with it (register_action brings it back with no grants but the default profile's)
      if (kind === "action") {
        delete ledger.scripts[name];
        delete ledger.actionAccess[name];
      }
    }
    else if (kind === "action") ledger.actions[name] = { hash: item.hash, fullObjectType: item.fullObjectType, appliedAt: now };
    else if (kind === "access") ledger.access[name] = { hash: item.hash, classHash: ledger.classes[classOf(state, name.slice(name.indexOf("/") + 1))]?.hash, appliedAt: now };
    else if (kind === "network-policy") {
      // the id can change: a change to an active policy is saved as a new one
      if (!recordedId) fail(`record network-policy ${name} --id <id replace_network_policy returned>`);
      ledger.networkPolicies[name] = { id: recordedId, hash: item.hash, scripts: item.scripts, appliedAt: now };
    }
    else ledger[KINDS[kind]][name] = { hash: item.hash, appliedAt: now };
  }
  const ordered = {
    app: ledger.app, profiles: ledger.profiles, classes: ledger.classes, access: ledger.access,
    actions: ledger.actions, actionAccess: ledger.actionAccess, plugins: ledger.plugins, sharedScripts: ledger.sharedScripts, scripts: ledger.scripts, eventScripts: ledger.eventScripts, networkPolicies: ledger.networkPolicies, webhooks: ledger.webhooks, assistants: ledger.assistants, ...(ledger.auth ? { auth: ledger.auth } : {}),
  };
  writeFileSync(state.ledgerPath, `${JSON.stringify(ordered, null, 2)}\n`);
  console.log(`recorded ${kind}: ${names.join(", ")}`);
}

// ---------------------------------------------------------------- output

function printProblems(problems) {
  if (!problems.length) { console.log("Manifests: no problems found."); return; }
  const errors = problems.filter((p) => p.level === "error").length;
  console.log(`Manifests: ${errors} error(s), ${problems.length - errors} warning(s)`);
  for (const p of problems) console.log(`  ${p.level === "error" ? "ERROR" : "warn "} ${p.where}: ${p.message}`);
}

const state = load();
if (!state) {
  if (command === "status") {
    console.log(`No ${dir}/ folder here. This is either a new app or an existing app not yet on BootstrApp.`);
    process.exit(0);
  }
  fail(`no ${dir}/ folder found (pass --dir <path>)`);
}

switch (command) {
  case "status": {
    const items = diff(state);
    const problems = check(state);
    if (asJson) { console.log(JSON.stringify({ app: state.app, items, problems }, null, 2)); break; }
    console.log(`App: ${state.app?.name ?? "(no app.json)"}${state.app?.title ? ` (${state.app.title})` : ""}`);
    const generated = ["platform.d.ts", "openapi.yaml"].map((f) => `${f}: ${existsSync(join(dir, "generated", f)) ? "present" : "missing"}`);
    console.log(`Generated: ${generated.join(", ")}`);
    const titles = { profile: "Profiles", class: "Classes", access: "Class access (profile/class)", action: "Actions", "action-access": "Action access", plugin: "Plugins", "shared-script": "Shared scripts", script: "Action scripts", "event-script": "Class event scripts", "network-policy": "Network policies", webhook: "Webhooks", assistant: "Assistants (@plugin.llm)", auth: "Sign-in (auth.json)" };
    for (const kind of Object.keys(titles)) {
      const group = items.filter((i) => i.kind === kind);
      if (!group.length) continue;
      console.log(`\n${titles[kind]}:`);
      for (const i of group) console.log(`  ${i.state.padEnd(8)} ${i.name}`);
    }
    const app = items.find((i) => i.kind === "app");
    if (app) console.log(`\nApp initialized on backend: ${app.state === "applied" ? "yes" : "not recorded"}`);
    console.log("");
    printProblems(problems);
    break;
  }
  case "check": {
    const problems = check(state);
    if (asJson) console.log(JSON.stringify(problems, null, 2));
    else printProblems(problems);
    process.exit(problems.some((p) => p.level === "error") ? 1 : 0);
  }
  case "plan": {
    const result = plan(state);
    if (!summary) { console.log(JSON.stringify(result, null, 2)); break; }
    for (const c of result.calls) console.log(`${c.tool.padEnd(22)} ${c.args?.script ? `${c.args.script} -> ${c.args.networkPolicyId || "no policy"}` : c.record?.[1] ?? c.args?.fullObjectType ?? ""}${c.note ? ` (${c.note})` : ""}`);
    for (const b of result.blocked) console.log(`BLOCKED ${b.kind} ${b.name}: ${b.reason}`);
    if (!result.calls.length && !result.blocked.length) console.log("Nothing to apply.");
    break;
  }
  case "record": {
    const [kind, ...names] = positional;
    if (!(kind in KINDS) || !names.length) fail(`usage: record <${Object.keys(KINDS).join("|")}> <name...>`);
    record(state, kind, names);
    break;
  }
  default:
    fail(`unknown command ${command} (status | check | plan | record)`);
}
