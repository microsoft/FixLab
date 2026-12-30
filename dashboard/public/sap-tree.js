// Sidebar tree of SAP system, client, package and object references. It lists only
// what the profile and saved SAP jobs mention; it never reads from an SAP system.
const levels = [
  ["system", "System not set"],
  ["client", "Client not set"],
  ["package", "Package not set"],
  ["objectRef", ""]
];

export function buildSapTree(contexts) {
  const root = new Map();
  for (const context of contexts) {
    if (!context || !levels.some(([field]) => context[field])) { continue; }
    let branch = root;
    const selection = {};
    for (const [field, missing] of levels) {
      const value = context[field] ?? "";
      if (!value && field === "objectRef") { break; }
      selection[field] = value;
      if (!branch.has(value)) {
        branch.set(value, { field, label: value || missing, context: { ...selection }, children: new Map() });
      }
      branch = branch.get(value).children;
    }
  }
  const sorted = (branch) => [...branch.values()]
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((node) => ({ ...node, children: sorted(node.children) }));
  return sorted(root);
}

let configured = null;
let jobContexts = [];
let available = false;
let select = () => {};
let signature = "";

function item(node) {
  const entry = document.createElement("li");
  const use = document.createElement("button");
  use.type = "button";
  use.className = "sap-tree-node";
  use.textContent = node.label;
  use.title = `Start an SAP job for ${node.label}`;
  use.addEventListener("click", () => select(node.context));
  entry.append(use);
  if (node.children.length) {
    const list = document.createElement("ul");
    list.append(...node.children.map(item));
    entry.append(list);
  }
  return entry;
}

function render() {
  const section = document.querySelector("#sap-navigation");
  section.hidden = !available;
  if (!available) { return; }
  const tree = buildSapTree([configured, ...jobContexts]);
  const next = JSON.stringify(tree.map(function plain(node) {
    return [node.label, node.children.map(plain)];
  }));
  if (next === signature) { return; }
  signature = next;
  document.querySelector("#sap-tree").replaceChildren(...tree.map(item));
  document.querySelector("#sap-tree-empty").hidden = tree.length > 0;
}

export function showSapWorkspace(isAvailable, context, onSelect) {
  available = isAvailable;
  configured = context ?? null;
  select = onSelect;
  render();
}

export function updateSapJobs(jobs) {
  jobContexts = jobs.filter((job) => job?.jobTarget === "sap").map((job) => job.sapContext);
  render();
}
