function getEl(elId) {
	return document.getElementById(elId);
}

const treeEl = getEl("tree");
const refreshBtn = getEl("refreshBtn");
const harrisonLink = getEl("harrison-link");

const expandedState = new Map();

refreshBtn.addEventListener("click", loadTabs);
harrisonLink.addEventListener("click", loadCredits);
document.addEventListener("DOMContentLoaded", loadTabs);

async function loadCredits() {
	const tabs = await chrome.tabs.query({});

	const existingTab = tabs.find((tab) => {
		return tab.url && tab.url.startsWith(harrisonLink.href);
	});

	if ( existingTab ) {
		await chrome.tabs.update(existingTab.id, { active: true });

		if ( existingTab.windowId !== undefined ) {
			await chrome.windows.update(existingTab.windowId, { focused: true });
		}
	} else {
		await chrome.tabs.create({ url: harrisonLink.href });
	}
}

async function loadTabs() {
	const tabs = await chrome.tabs.query({ currentWindow: true });

	const normalTabs = tabs.filter((tab) => {
		if (!tab.url) return false;
		return (
			tab.url.startsWith("http://") || tab.url.startsWith("https://")
		);
	});

	const activeTab = normalTabs.find((tab) => tab.active) || null;
	const tree = buildDisplayTree(normalTabs, activeTab?.id ?? null);
	initializeExpandedState(tree);
	renderTree(tree);
}

function createTrieNode(segment = "", fullPath = "") {
	return {
		segment,
		fullPath,
		children: new Map(),
		tabsHere: [],
		subtreeTabs: []
	};
}

function createDisplayNode({
	key,
	type,
	title,
	subtitle = "",
	tooltip = "",
	icon = "",
	tabs = [],
	children = [],
	primaryTabId = null,
	containsActive = false,
	isDirectActive = false,
	isExpanded = false
}) {
	return {
		key,
		type,
		title,
		subtitle,
		tooltip,
		icon,
		tabs,
		children,
		primaryTabId,
		containsActive,
		isDirectActive,
		isExpanded
	};
}

function buildDisplayTree(tabs, activeTabId) {
	const tabsByOrigin = new Map();

	for (const tab of tabs) {
		let url;

		try {
			url = new URL(tab.url);
		} catch {
			continue;
		}

		const origin = url.origin;
		if (!tabsByOrigin.has(origin)) {
			tabsByOrigin.set(origin, []);
		}

		tabsByOrigin.get(origin).push({
			...tab,
			parsedUrl: url
		});
	}

	const root = {
		children: []
	};

	for (const [origin, originTabs] of tabsByOrigin.entries()) {
		const trieRoot = buildOriginTrie(originTabs);
		populateSubtreeTabs(trieRoot);

		const host = new URL(origin).host;
		const representativeTab = chooseRepresentativeTab(originTabs, activeTabId);

		const originNode = createDisplayNode({
			key: origin,
			type: "origin",
			title: host,
			subtitle: `${originTabs.length} tab${originTabs.length === 1 ? "" : "s"}`,
			tooltip: origin,
			icon: representativeTab?.favIconUrl || "",
			tabs: trieRoot.subtreeTabs,
			children: buildCompressedChildren(origin, trieRoot, [], activeTabId),
			primaryTabId: representativeTab?.id ?? null,
			containsActive: originTabs.some((tab) => tab.id === activeTabId),
			isDirectActive: false
		});

		root.children.push(originNode);
	}

	root.children.sort((a, b) => a.title.localeCompare(b.title));
	return root;
}

function buildOriginTrie(tabs) {
	const root = createTrieNode("", "");

	for (const tab of tabs) {
		const pathname = normalizePathname(tab.parsedUrl.pathname);
		const segments = pathname.split("/").filter(Boolean);

		if (segments.length === 0) {
			root.tabsHere.push(tab);
			continue;
		}

		let current = root;
		let accumulated = "";

		for (const segment of segments) {
			accumulated += `/${segment}`;

			if (!current.children.has(segment)) {
				current.children.set(segment, createTrieNode(segment, accumulated));
			}

			current = current.children.get(segment);
		}

		current.tabsHere.push(tab);
	}

	return root;
}

function populateSubtreeTabs(node) {
	node.subtreeTabs = [...node.tabsHere];

	for (const child of node.children.values()) {
		populateSubtreeTabs(child);
		node.subtreeTabs.push(...child.subtreeTabs);
	}
}

function buildCompressedChildren(origin, node, prefixSegments, activeTabId) {
	const result = [];

	for (const child of sortedChildren(node)) {
		const compressed = compressChain(child, [...prefixSegments]);
		result.push(buildDisplayNodeFromCompressed(origin, compressed, activeTabId));
	}

	if (node.tabsHere.length > 0) {
		const homepageTabsNode = buildTabsLeafOrDuplicatesNode({
			key: `${origin}/`,
			pathText: "/",
			tabs: node.tabsHere,
			activeTabId
		});

		result.unshift(homepageTabsNode);
	}

	return result;
}

function compressChain(startNode, inheritedPrefixSegments) {
	const combinedSegments = [...inheritedPrefixSegments, startNode.segment];
	let current = startNode;

	while (current.tabsHere.length === 0 && current.children.size === 1) {
		const next = current.children.values().next().value;
		combinedSegments.push(next.segment);
		current = next;
	}

	return {
		node: current,
		combinedSegments
	};
}

function buildDisplayNodeFromCompressed(origin, compressed, activeTabId) {
	const { node, combinedSegments } = compressed;
	const pathText = combinedSegments.join("/");
	const fullUrlPrefix = `${origin}/${pathText}`;

	if (node.children.size === 0) {
		return buildTabsLeafOrDuplicatesNode({
			key: fullUrlPrefix,
			pathText,
			tabs: node.tabsHere,
			activeTabId
		});
	}

	const representativeTab = chooseRepresentativeTab(node.subtreeTabs, activeTabId);

	return createDisplayNode({
		key: fullUrlPrefix,
		type: "group",
		title: formatCompressedPath(pathText),
		subtitle: `${node.subtreeTabs.length} tab${
			node.subtreeTabs.length === 1 ? "" : "s"
		}`,
		tooltip: `${origin}/${pathText}`,
		icon: representativeTab?.favIconUrl || "",
		tabs: node.subtreeTabs,
		children: buildCompressedChildren(origin, node, combinedSegments, activeTabId),
		primaryTabId: representativeTab?.id ?? null,
		containsActive: node.subtreeTabs.some((tab) => tab.id === activeTabId),
		isDirectActive: false
	});
}

function buildTabsLeafOrDuplicatesNode({ key, pathText, tabs, activeTabId }) {
	if (tabs.length <= 1) {
		const tab = tabs[0] || null;

		return createDisplayNode({
			key,
			type: "leaf",
			title:
				tab?.title || tab?.parsedUrl?.pathname || tab?.parsedUrl?.href || "(untitled)",
			subtitle: formatLeafSubtitle(pathText, tabs.length),
			tooltip: tab?.url || "",
			icon: tab?.favIconUrl || "",
			tabs,
			children: [],
			primaryTabId: tab?.id ?? null,
			containsActive: tabs.some((item) => item.id === activeTabId),
			isDirectActive: tab?.id === activeTabId
		});
	}

	const duplicateChildren = tabs
		.slice()
		.sort((a, b) => {
			const titleA = a.title || "";
			const titleB = b.title || "";
			if (titleA !== titleB) {
				return titleA.localeCompare(titleB);
			}
			return a.id - b.id;
		})
		.map((tab) =>
			createDisplayNode({
				key: `${key}#tab-${tab.id}`,
				type: "tab",
				title: tab.title || tab.parsedUrl?.pathname || tab.url || "(untitled)",
				subtitle: tab.url || "",
				tooltip: tab.url || "",
				icon: tab.favIconUrl || "",
				tabs: [tab],
				children: [],
				primaryTabId: tab.id,
				containsActive: tab.id === activeTabId,
				isDirectActive: tab.id === activeTabId
			})
		);

	const representativeTab = chooseRepresentativeTab(tabs, activeTabId);

	return createDisplayNode({
		key,
		type: "duplicates",
		title: chooseLeafTitle(tabs),
		subtitle: formatLeafSubtitle(pathText, tabs.length),
		tooltip: representativeTab?.url || "",
		icon: representativeTab?.favIconUrl || "",
		tabs,
		children: duplicateChildren,
		primaryTabId: representativeTab?.id ?? null,
		containsActive: tabs.some((tab) => tab.id === activeTabId),
		isDirectActive: false
	});
}

function initializeExpandedState(root) {
	walkNodes(root.children, (node) => {
		if (node.children.length === 0) {
			return;
		}

		if (!expandedState.has(node.key)) {
			const shouldDefaultOpen =
				node.type === "origin" ||
				node.type === "duplicates" ||
				node.containsActive;

			expandedState.set(node.key, shouldDefaultOpen);
		}

		node.isExpanded = expandedState.get(node.key) === true;
	});
}

function walkNodes(nodes, callback) {
	for (const node of nodes) {
		callback(node);
		if (node.children.length > 0) {
			walkNodes(node.children, callback);
		}
	}
}

function sortedChildren(node) {
	return Array.from(node.children.values()).sort((a, b) =>
		a.segment.localeCompare(b.segment)
	);
}

function chooseRepresentativeTab(tabs, activeTabId) {
	return tabs.find((tab) => tab.id === activeTabId) || tabs[0] || null;
}

function chooseLeafTitle(tabs) {
	if (tabs.length === 0) {
		return "(untitled)";
	}

	if (tabs.length === 1) {
		return tabs[0].title || tabs[0].parsedUrl.pathname || tabs[0].parsedUrl.href;
	}

	const titleCounts = new Map();

	for (const tab of tabs) {
		const title = tab.title || "(untitled)";
		titleCounts.set(title, (titleCounts.get(title) || 0) + 1);
	}

	const sorted = Array.from(titleCounts.entries()).sort((a, b) => {
		if (b[1] !== a[1]) return b[1] - a[1];
		return a[0].localeCompare(b[0]);
	});

	return sorted[0][0];
}

function formatCompressedPath(pathText) {
	const parts = pathText.split("/").filter(Boolean);

	if (parts.length <= 2) {
		return pathText;
	}

	return `.../${parts.slice(-2).join("/")}`;
}

function formatLeafSubtitle(pathText, count) {
	const countText = `${count} tab${count === 1 ? "" : "s"}`;
	return `${pathText} • ${countText}`;
}

function normalizePathname(pathname) {
	if (!pathname || pathname === "/") {
		return "/";
	}

	return pathname.endsWith("/") && pathname !== "/"
		? pathname.slice(0, -1)
		: pathname;
}

function renderTree(root) {
	treeEl.innerHTML = "";

	for (const node of root.children) {
		treeEl.appendChild(renderNode(node, 0));
	}
}

function renderNode(node, depth) {
	const container = document.createElement("div");

	const row = document.createElement("div");
	row.className = "node-row";
	row.title = node.tooltip || "";

	if (node.containsActive) {
		row.classList.add("contains-active");
	}

	if (node.isDirectActive) {
		row.classList.add("is-direct-active");
	}

	if (node.primaryTabId !== null) {
		row.classList.add("clickable");
		row.addEventListener("click", async () => {
			await chrome.tabs.update(node.primaryTabId, { active: true });
			window.close();
		});
	}

	const labelWrap = document.createElement("div");
	labelWrap.className = "node-label-wrap";
	labelWrap.style.paddingLeft = `${depth * 18}px`;

	const expander = document.createElement("button");
	expander.type = "button";
	expander.className = "node-expander";

	if (node.children.length > 0) {
		expander.textContent = node.isExpanded ? "▾" : "▸";
		expander.title = node.isExpanded ? "Collapse" : "Expand";
		expander.addEventListener("click", (event) => {
			event.stopPropagation();

			console.log('expander click', expandedState.get(node.key), node.key);

			const current = expandedState.get(node.key) === true;
			expandedState.set(node.key, !current);

			loadTabs();
		});
	} else {
		expander.classList.add("placeholder");
		expander.textContent = "▸";
		expander.tabIndex = -1;
	}

	const icon = document.createElement("img");
	icon.className = "node-icon";
	icon.alt = "";

	if (node.icon) {
		icon.src = node.icon;
	} else {
		icon.src = getFallbackIcon(node.type);
	}

	const textWrap = document.createElement("div");
	textWrap.className = "node-text-wrap";

	const title = document.createElement("div");
	title.className = "node-title";
	title.textContent = node.title;

	const meta = document.createElement("div");
	meta.className = "node-meta";
	meta.textContent = node.subtitle;

	textWrap.appendChild(title);
	textWrap.appendChild(meta);

	labelWrap.appendChild(expander);
	labelWrap.appendChild(icon);
	labelWrap.appendChild(textWrap);

	const actions = document.createElement("div");
	actions.className = "row-actions";

	const closeBtn = document.createElement("button");
	closeBtn.className = "close-btn";
	closeBtn.type = "button";
	closeBtn.textContent = "×";
	closeBtn.title = "Close all tabs in this group";
	closeBtn.addEventListener("click", async (event) => {
		event.stopPropagation();

		const ids = Array.from(new Set(node.tabs.map((tab) => tab.id)));
		if (ids.length > 0) {
			await chrome.tabs.remove(ids);
			await loadTabs();
		}
	});

	actions.appendChild(closeBtn);

	row.appendChild(labelWrap);
	row.appendChild(actions);
	container.appendChild(row);

	if (node.children.length > 0 && node.isExpanded) {
		for (const child of node.children) {
			container.appendChild(renderNode(child, depth + 1));
		}
	}

	return container;
}

function getFallbackIcon(type) {
	const fill =
		type === "group" || type === "origin" || type === "duplicates"
			? "#8a9099"
			: "#6f7680";

	return (
		"data:image/svg+xml;charset=UTF-8," +
		encodeURIComponent(`
			<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">
				<rect x="2" y="3" width="12" height="10" rx="2" fill="${fill}"/>
			</svg>
		`)
	);
}
