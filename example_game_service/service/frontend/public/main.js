import { clearSession, logout, postAuth, request, resumeSession, saveSession, sessionSignal } from "/api.js";

const element = (id) => document.getElementById(id);
const field = (form, name) => String(form.get(name) ?? "").trim();
const pathValue = (value) => encodeURIComponent(value);
const viewNames = new Set(Array.from(document.querySelectorAll("[data-view]"), (view) => view.dataset.view));

let state = {
  organizations: [],
  selectedOrganization: "",
  view: "organizations",
  members: [],
  schemas: [],
  issuedCredentials: [],
  heldCredentials: [],
  portfolios: [],
};

const claimTemplate = [
  { name: "qualification", value_type: "string", visibility: "public" },
  { name: "status", value_type: "string", visibility: "public" },
  { name: "subject_kind", value_type: "string", visibility: "public" },
  { name: "subject_id", value_type: "string", visibility: "private" },
  { name: "evidence_policy", value_type: "string", visibility: "private" },
  { name: "evidence_note", value_type: "string", visibility: "private" },
];

function setNotice(message = "", error = false) {
  const notice = element("notice");
  if (!notice) return;
  notice.textContent = message;
  notice.hidden = !message;
  notice.classList.toggle("error", error);
}

function showResult(id, message) {
  const output = element(id);
  output.textContent = message;
  output.hidden = !message;
}

function option(value, label) {
  const item = document.createElement("option");
  item.value = value;
  item.textContent = label;
  return item;
}

function renderOptions(id, items, label, empty, preferred = "") {
  const select = element(id);
  const current = preferred || select.value;
  select.replaceChildren(option("", empty));
  for (const item of items) select.append(option(item.id, label(item)));
  if (items.some((item) => item.id === current)) select.value = current;
  else if (items.length) select.value = items[0].id;
}

function selectedItem(id, items, message) {
  const value = element(id).value;
  const item = items.find((entry) => entry.id === value);
  if (!item) throw new Error(message);
  return item;
}

function activeOrganization() {
  const organization = state.organizations.find((item) => item.id === state.selectedOrganization);
  if (!organization) throw new Error("Create or select an organization first.");
  return organization;
}

function applyPermissions() {
  const role = state.organizations.find((item) => item.id === state.selectedOrganization)?.role || "";
  for (const fieldset of document.querySelectorAll("[data-owner]")) {
    fieldset.disabled = role !== "owner";
  }
  for (const fieldset of document.querySelectorAll("[data-issuer]")) {
    fieldset.disabled = role !== "owner" && role !== "issuer";
  }
}

function showView(name) {
  state.view = viewNames.has(name) ? name : "organizations";
  sessionStorage.setItem("skills.view", state.view);
  for (const view of document.querySelectorAll("[data-view]")) view.hidden = view.dataset.view !== state.view;
  for (const button of document.querySelectorAll("[data-view-target]")) {
    const active = button.dataset.viewTarget === state.view;
    button.classList.toggle("active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  }
}

function showAuth() {
  state = null;
  element("workspace").replaceChildren();
  element("workspace-nav").replaceChildren();
  element("auth-form").reset();
  element("auth-panel").hidden = false;
  element("workspace").hidden = true;
  element("workspace-nav").hidden = true;
  element("logout").hidden = true;
  element("auth-status").textContent = "";
  element("auth-status").classList.remove("error");
}

sessionSignal.addEventListener("abort", showAuth);

window.addEventListener("pageshow", (event) => {
  if (event.persisted) window.location.reload();
});

function showWorkspace() {
  for (const form of document.forms) form.reset();
  element("auth-panel").hidden = true;
  element("workspace").hidden = false;
  element("workspace-nav").hidden = false;
  element("logout").hidden = false;
  showView(state.view);
}

function bindForm(id, action) {
  const form = element(id);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    setNotice();
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await action(new FormData(form), form);
    } catch (error) {
      setNotice(error.message || "The request could not be completed.", true);
    } finally {
      submit.disabled = false;
    }
  });
}

function bindButton(id, action) {
  const button = element(id);
  button.addEventListener("click", async () => {
    setNotice();
    button.disabled = true;
    try {
      await action();
    } catch (error) {
      setNotice(error.message || "The request could not be completed.", true);
    } finally {
      button.disabled = false;
    }
  });
}

function renderOrganizations(preferred = state.selectedOrganization) {
  renderOptions(
    "org-select",
    state.organizations,
    (organization) => `${organization.name} · ${organization.role}`,
    "Create an organization first",
    preferred,
  );
  state.selectedOrganization = element("org-select").value;
  sessionStorage.setItem("skills.organization", state.selectedOrganization);
  applyPermissions();
}

function renderMembers() {
  const editableMembers = state.members.filter((member) => member.role !== "owner");
  renderOptions(
    "member-role-user",
    editableMembers,
    (member) => `${member.username} · ${member.role}`,
    "No editable members",
  );
  renderOptions(
    "credential-holder",
    state.members,
    (member) => `${member.username} · ${member.role}`,
    "No organization members",
  );
  const form = element("member-role-form");
  const disabled = editableMembers.length === 0;
  form.elements.user_id.disabled = disabled;
  form.elements.role.disabled = disabled;
  form.querySelector('button[type="submit"]').disabled = disabled;
}

function renderSchemas(preferred = "") {
  for (const id of ["schema-select", "credential-schema"]) {
    renderOptions(id, state.schemas, (schema) => schema.name, "No qualifications yet", preferred);
  }
}

function credentialEntries() {
  const entries = [];
  const seen = new Set();
  for (const credential of state.heldCredentials) {
    entries.push({ ...credential, source: "held" });
    seen.add(credential.id);
  }
  for (const credential of state.issuedCredentials) {
    if (!seen.has(credential.id)) entries.push({ ...credential, source: "issued" });
  }
  return entries;
}

function renderCredentials(preferred = "") {
  const credentials = credentialEntries();
  const label = (credential) => credential.source === "held"
    ? `${credential.schema_name} · from ${credential.issuer_organization_name}`
    : `${credential.schema_name} · ${credential.holder_username}`;
  renderOptions("credential-select", credentials, label, "No credentials available", preferred);
  renderOptions("proof-credential", credentials, label, "No credentials available", preferred);
}

function renderPortfolios(preferred = "") {
  renderOptions("portfolio-select", state.portfolios, (portfolio) => portfolio.name, "No portfolios yet", preferred);
}

async function loadOrganizations(preferred = state.selectedOrganization) {
  const response = await request("/api/v1/organizations?limit=100");
  state.organizations = response.items;
  renderOrganizations(preferred);
  await loadOrganizationData();
}

async function loadMembers() {
  const role = state.organizations.find((item) => item.id === state.selectedOrganization)?.role;
  if (!state.selectedOrganization || (role !== "owner" && role !== "issuer")) {
    state.members = [];
    renderMembers();
    return;
  }
  const response = await request(`/api/v1/organizations/${pathValue(state.selectedOrganization)}/members?limit=100`);
  state.members = response.items.map((member) => ({ ...member, id: member.user_id }));
  renderMembers();
}

async function loadSchemas(preferred = "") {
  if (!state.selectedOrganization) {
    state.schemas = [];
    renderSchemas();
    return;
  }
  const response = await request(
    `/api/v1/organizations/${pathValue(state.selectedOrganization)}/qualification-schemas?limit=100`,
  );
  state.schemas = response.items;
  renderSchemas(preferred);
}

async function loadCredentials(preferred = "") {
  const held = await request("/api/v1/credentials?limit=100");
  state.heldCredentials = held.items;
  const role = state.organizations.find((item) => item.id === state.selectedOrganization)?.role;
  if (state.selectedOrganization && (role === "owner" || role === "issuer")) {
    const issued = await request(
      `/api/v1/organizations/${pathValue(state.selectedOrganization)}/credentials?limit=100`,
    );
    state.issuedCredentials = issued.items;
  } else {
    state.issuedCredentials = [];
  }
  renderCredentials(preferred);
}

async function loadPortfolios(preferred = "") {
  const response = await request("/api/v1/portfolios?limit=100");
  state.portfolios = response.items;
  renderPortfolios(preferred);
}

async function loadOrganizationData() {
  applyPermissions();
  if (!state.selectedOrganization) {
    state.members = [];
    state.schemas = [];
    state.issuedCredentials = [];
    renderMembers();
    renderSchemas();
    renderCredentials();
    await Promise.all([loadCredentials(), loadPortfolios()]);
    return;
  }
  await Promise.all([
    loadMembers(),
    loadSchemas(),
    loadCredentials(),
    loadPortfolios(),
  ]);
}

for (const button of document.querySelectorAll("[data-view-target]")) {
  button.addEventListener("click", () => showView(button.dataset.viewTarget));
}

let authMode = "login";

element("auth-toggle").addEventListener("click", () => {
  authMode = authMode === "login" ? "register" : "login";
  element("auth-heading").textContent = authMode === "login" ? "Sign in" : "Create account";
  element("auth-help").textContent = authMode === "login"
    ? "Use your account to manage credentials and portfolios."
    : "Choose a username and a password of at least 12 characters.";
  element("auth-submit").textContent = authMode === "login" ? "Sign in" : "Register";
  element("auth-toggle").textContent = authMode === "login" ? "Create an account" : "I already have an account";
  element("auth-password").minLength = authMode === "login" ? 1 : 12;
  element("auth-password").autocomplete = authMode === "login" ? "current-password" : "new-password";
  element("auth-status").textContent = "";
  element("auth-status").classList.remove("error");
});

element("auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const submit = element("auth-submit");
  submit.disabled = true;
  element("auth-status").textContent = "";
  try {
    const username = field(form, "username");
    const password = String(form.get("password") ?? "");
    if (authMode === "register") {
      await postAuth("register", { username, password });
      element("auth-password").value = "";
      element("auth-toggle").click();
      element("auth-status").textContent = "Account created. Sign in to continue.";
    } else {
      const session = await postAuth("login", { username, password });
      saveSession(session);
      element("auth-form").reset();
      element("auth-panel").hidden = true;
      window.location.reload();
    }
  } catch (error) {
    element("auth-status").textContent = error.message || "The request could not be completed.";
    element("auth-status").classList.add("error");
  } finally {
    submit.disabled = false;
  }
});

bindButton("logout", async () => {
  const pending = logout();
  const submit = element("auth-submit");
  const status = element("auth-status");
  submit.disabled = true;
  status.textContent = "Signing out.";
  try {
    await pending;
    status.textContent = "Signed out.";
  } catch {
    status.textContent = "Signed out of this tab. The server could not confirm sign-out.";
    status.classList.add("error");
  } finally {
    submit.disabled = false;
  }
});

bindButton("org-reload", async () => {
  await loadOrganizations();
  setNotice("Organizations refreshed.");
});

element("org-select").addEventListener("change", async (event) => {
  state.selectedOrganization = event.target.value;
  sessionStorage.setItem("skills.organization", state.selectedOrganization);
  setNotice();
  try {
    await loadOrganizationData();
  } catch (error) {
    setNotice(error.message || "The organization could not be loaded.", true);
  }
});

bindForm("org-create-form", async (form, htmlForm) => {
  const organization = await request("/api/v1/organizations", {
    method: "POST",
    body: { name: field(form, "name") },
  });
  htmlForm.reset();
  await loadOrganizations(organization.id);
  showResult("org-result", `Created ${organization.name}.`);
});

bindForm("invite-create-form", async (form) => {
  const invitation = await request(
    `/api/v1/organizations/${pathValue(activeOrganization().id)}/invitations`,
    { method: "POST", body: { role: field(form, "role") } },
  );
  element("invitation-token-output").value = invitation.token;
  element("invitation-token-result").hidden = false;
  setNotice("Invitation created. Share the token with its recipient.");
});

bindForm("invite-accept-form", async (form, htmlForm) => {
  const membership = await request("/api/v1/invitations/accept", {
    method: "POST",
    body: { token: field(form, "token") },
  });
  htmlForm.reset();
  await loadOrganizations(membership.organization_id);
  setNotice(`Joined ${membership.organization_name}.`);
});

bindButton("members-reload", async () => {
  await loadMembers();
  setNotice("Members refreshed.");
});

bindForm("member-role-form", async (form) => {
  const member = await request(
    `/api/v1/organizations/${pathValue(activeOrganization().id)}/members/${pathValue(field(form, "user_id"))}`,
    { method: "PATCH", body: { role: field(form, "role") } },
  );
  await loadMembers();
  showResult("member-result", `${member.username} is now ${member.role}.`);
});

bindButton("schemas-reload", async () => {
  await loadSchemas();
  setNotice("Qualifications refreshed.");
});

bindForm("schema-create-form", async (form, htmlForm) => {
  const schema = await request(
    `/api/v1/organizations/${pathValue(activeOrganization().id)}/qualification-schemas`,
    {
      method: "POST",
      body: { name: field(form, "name"), claims: claimTemplate },
    },
  );
  htmlForm.reset();
  await loadSchemas(schema.id);
  showResult("schema-result", `Created ${schema.name}.`);
});

bindButton("credentials-reload", async () => {
  await loadCredentials();
  setNotice("Credentials refreshed.");
});

bindForm("credential-create-form", async (form, htmlForm) => {
  const schema = selectedItem("credential-schema", state.schemas, "Select a qualification.");
  const holder = selectedItem("credential-holder", state.members, "Select a holder.");
  const credential = await request(
    `/api/v1/organizations/${pathValue(activeOrganization().id)}/credentials`,
    {
      method: "POST",
      body: {
        schema_id: schema.id,
        holder_id: holder.user_id,
        claims: {
          status: field(form, "status"),
          subject_kind: field(form, "subject_kind"),
          evidence_policy: "holder",
          evidence_note: field(form, "evidence_note"),
        },
      },
    },
  );
  htmlForm.reset();
  await loadCredentials(credential.id);
  showResult("credential-result", `Issued ${schema.name} to ${holder.username}.`);
});

bindButton("credential-public", async () => {
  const summary = selectedItem("credential-select", credentialEntries(), "Select a credential.");
  const credential = await request(`/api/v1/credentials/${pathValue(summary.id)}`, { auth: false });
  const claims = credential.public_claims;
  showResult(
    "credential-access-result",
    `${claims.qualification || summary.schema_name}\nStatus: ${claims.status || "not supplied"}\nSubject: ${claims.subject_kind || "not supplied"}`,
  );
});

bindButton("credential-evidence", async () => {
  const summary = selectedItem("credential-select", credentialEntries(), "Select a credential.");
  if (summary.source !== "held") throw new Error("Select a credential held by your account.");
  const proofs = [];
  for (const claim of ["evidence_policy", "subject_id"]) {
    const response = await request(
      `/api/v1/credentials/${pathValue(summary.id)}/proofs/holder/${claim}`,
    );
    proofs.push(response.proof);
  }
  const grant = await request(`/api/v1/credentials/${pathValue(summary.id)}/evidence-grants`, {
    method: "POST",
    body: { proofs },
  });
  const evidence = await request(`/api/v1/credentials/${pathValue(summary.id)}/evidence`, {
    headers: { "X-Evidence-Grant": grant.token },
  });
  showResult("credential-access-result", evidence.evidence_note);
});

bindForm("proof-form", async (form) => {
  const credentialID = field(form, "credential_id");
  const proofType = field(form, "proof_type");
  const claimName = field(form, "claim_name");
  const response = await request(
    `/api/v1/credentials/${pathValue(credentialID)}/proofs/${proofType}/${pathValue(claimName)}`,
    { auth: proofType === "holder" },
  );
  showResult("proof-result", `${response.proof.claim_name}: ${response.proof.value}`);
});

bindButton("portfolios-reload", async () => {
  await loadPortfolios();
  setNotice("Portfolios refreshed.");
});

bindForm("portfolio-create-form", async (form, htmlForm) => {
  const portfolio = await request("/api/v1/portfolios", {
    method: "POST",
    body: {
      name: field(form, "name"),
      holder_message: field(form, "holder_message"),
    },
  });
  htmlForm.reset();
  await loadPortfolios(portfolio.id);
  showResult("portfolio-result", `Created ${portfolio.name}.`);
});

bindButton("portfolio-private", async () => {
  const portfolio = selectedItem("portfolio-select", state.portfolios, "Select a portfolio.");
  const result = await request(`/api/v1/portfolios/${pathValue(portfolio.id)}/private/recommendation`);
  showResult("portfolio-access-result", result.holder_message);
});

bindForm("package-upload-form", async (form, htmlForm) => {
  const portfolio = selectedItem("portfolio-select", state.portfolios, "Select a portfolio.");
  const archive = form.get("archive");
  if (!(archive instanceof File) || !archive.name) throw new Error("Choose a TAR archive.");
  if (archive.size > 1048576) throw new Error("The archive must be 1 MiB or smaller.");
  const body = new FormData();
  body.append("archive", archive, archive.name);
  await request(`/api/v1/portfolios/${pathValue(portfolio.id)}/packages`, {
    method: "POST",
    body,
  });
  htmlForm.reset();
  setNotice(`Uploaded a package to ${portfolio.name}.`);
});

bindButton("portfolio-preview", async () => {
  const portfolio = selectedItem("portfolio-select", state.portfolios, "Select a portfolio.");
  const result = await request(`/api/v1/portfolios/${pathValue(portfolio.id)}/preview`, { method: "POST" });
  const values = Object.entries(result.sample || {}).map(([key, value]) => `${key}: ${String(value)}`).join("\n");
  showResult("portfolio-access-result", values || "The sample is empty.");
});

(async function bootstrap() {
  try {
    if (!await resumeSession()) {
      clearSession();
      return;
    }
    state.view = sessionStorage.getItem("skills.view") || "organizations";
    state.selectedOrganization = sessionStorage.getItem("skills.organization") || "";
    showWorkspace();
    await loadOrganizations();
  } catch {
    clearSession();
  }
})();
