const { invoke } = window.__TAURI__.core;
const { open, save } = window.__TAURI__.dialog;

const $ = selector => document.querySelector(selector);
const elements = {
  message: $("#message"),
  status: $("#statusBadge"),
  previewAnimation: $("#workspaceAnimation"),
  previewCanvas: $("#workspaceCanvas"),
  workspaceCanvas: $("#workspaceCanvas"),
  previewToggle: $("#workspacePlay"),
  workspacePlay: $("#workspacePlay"),
  workspaceAnimation: $("#workspaceAnimation"),
};

let loadedAssetKey = "";
let currentInputPath = "";
let currentAtlasPath = "";
let defaultOutputDir = "";
let currentSummary = null;
let selectedBoneName = "";
let selectedSlotName = "";
let selectedConstraintId = "";
let selectedMeshId = "";
let lastBatches = [];
let previewing = false;
let animationFrame = 0;
let lastPreviewTick = 0;
let previewTextures = [];
let autoLoading = false;
let activeTool = "select";
let editorSelection = null;
let selectedBoneNames = new Set();
let lastSelectedTreeBoneName = null;
let activeSkinNames = new Set();
let viewportTransform = null;
let viewportCamera = null;
let baseViewportBounds = null;
let viewportBones = [];
let viewportMeshVertices = [];
let dragState = null;
let draftBoneTransform = null;
let draftBoneTransforms = null;
let draftMeshVertex = null;
let draftAttachmentTransform = null;
let hoveredScaleHandle = null;
let timelineCurrentTime = 0;
let timelineScrubbing = false;
let timelineScrubTrack = null;
let previewGeneration = 0;
let bonePreviewGeneration = 0;
let pendingBonePreview = null;
let bonePreviewPromise = null;
let poseMode = "setup";
let autoKeyEnabled = false;
let lastSelectedAnimation = "";
let exportJsonFormat = "json";
let exportVersion = "3.8.75";
let exportVersionManual = false;
let exportExtCustom = false;
const dirtyBoneProps = new Map();
const workspaceOptions = {
  bones: { selectable: true, visible: true, showName: false },
  images: { selectable: false, visible: true, showName: false },
};
const collapsedTreeNodes = new Set(["group:constraints"]);
let keyDragState = null;
let timelineMarqueeState = null;
let selectedKeyframes = [];
let selectedKeyframeIds = new Set();
let lastInteractionScope = "viewport";
let pendingBoneCreate = null;
let namePromptHandler = null;
let inspectorModalHandler = null;
let setDockTabFn = () => {};

function setBusy(isBusy) {
  if ($("#importConfirmBtn")) $("#importConfirmBtn").disabled = isBusy;
  if ($("#importBrowseBtn")) $("#importBrowseBtn").disabled = isBusy;
  if ($("#exportConfirmBtn")) $("#exportConfirmBtn").disabled = isBusy;
  if ($("#menuImportDataBtn")) $("#menuImportDataBtn").disabled = isBusy;
  if ($("#menuExportBtn")) $("#menuExportBtn").disabled = isBusy;
}

function setMessage(text, isError = false) {
  elements.message.textContent = text;
  if (elements.status) {
    elements.status.textContent = isError ? "CÓ LỖI" : "SẴN SÀNG";
    elements.status.classList.toggle("error", isError);
  }
}

function selectedAtlas() {
  return currentAtlasPath.trim() || null;
}

function requireInput() {
  const input = currentInputPath.trim();
  if (!input) {
    throw new Error("Chưa nạp dữ liệu Spine. Vào File > Import Data (Ctrl+I).");
  }
  return input;
}

function updateAutoKeyUi() {
  const btn = $("#workspaceAutoKey");
  if (!btn) return;
  btn.classList.toggle("active", autoKeyEnabled);
  btn.setAttribute("aria-pressed", String(autoKeyEnabled));
}

function getRecentFolders(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(x => typeof x === "string" && x.trim()) : [];
  } catch {
    return [];
  }
}

function pushRecentFolder(storageKey, folder) {
  const clean = folder.trim();
  if (!clean) return;
  const list = [clean, ...getRecentFolders(storageKey).filter(x => x !== clean)].slice(0, 8);
  try {
    localStorage.setItem(storageKey, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

async function importFolderAssets(folder) {
  const trimmed = String(folder || "").trim();
  if (!trimmed) {
    setMessage("Vui lòng chọn hoặc nhập đường dẫn thư mục.", true);
    return null;
  }
  if (autoLoading) return null;
  autoLoading = true;
  setBusy(true);
  setMessage("Đang quét thư mục và nạp .skel/.json, .atlas, .png...");
  try {
    baseViewportBounds = null;
    viewportCamera = null;
    const res = await invoke("import_folder_assets", { folder: trimmed });
    currentInputPath = res.input;
    currentAtlasPath = res.atlas;
    loadedAssetKey = `${res.input}\u0000${res.atlas}`;
    exportVersionManual = false;
    exportVersion = res.summary?.export_version || "3.8.75";
    renderSummary(res.summary);
    await renderSetupPose(res.input);
    pushRecentFolder("spineToolkitRecentImportFolders", trimmed);
    $("#importDataModal")?.classList.add("hidden");
    setDockTabFn("tree");
    const fileName = res.input.split(/[\\/]/).pop() || res.input;
    const verBadge = res.summary?.spine_version ? ` · Spine ${res.summary.spine_version}` : "";
    setMessage(`Đã import "${fileName}" từ thư mục (${res.png_count} PNG${verBadge}).`);
    return res;
  } catch (error) {
    setMessage(String(error), true);
    throw error;
  } finally {
    autoLoading = false;
    setBusy(false);
  }
}

function stopPreview() {
  previewGeneration += 1;
  previewing = false;
  cancelAnimationFrame(animationFrame);
  elements.previewToggle.textContent = "Phát";
  elements.workspacePlay.textContent = "Phát";
  updateEditorTools();
  if (currentSummary) drawFrame(lastBatches);
}

function clearSummary() {
  loadedAssetKey = "";
  currentInputPath = "";
  currentAtlasPath = "";
  currentSummary = null;
  exportVersion = "3.8.75";
  exportVersionManual = false;
  editorSelection = null;
  selectedBoneNames.clear();
  lastSelectedTreeBoneName = null;
  activeSkinNames.clear();
  poseMode = "setup";
  lastSelectedAnimation = "";
  dirtyBoneProps.clear();
  keyDragState = null;
  timelineMarqueeState = null;
  selectedKeyframes = [];
  selectedKeyframeIds = new Set();
  updatePoseModeUi();
  dragState = null;
  draftBoneTransform = null;
  draftBoneTransforms = null;
  draftMeshVertex = null;
  draftAttachmentTransform = null;
  hoveredScaleHandle = null;
  viewportTransform = null;
  viewportCamera = null;
  baseViewportBounds = null;
  viewportBones = [];
  viewportMeshVertices = [];
  stopPreview();
  previewTextures = [];
  lastBatches = [];
  $("#skinTabCount").textContent = "0";
  $("#dockSkinsBadge").textContent = "0";
  $("#skinTabList").replaceChildren();
  $("#skinTabList").classList.add("empty-state");
  $("#skinTabList").textContent = "Chọn skeleton để xem skins.";
  $("#workspaceTree").replaceChildren();
  $("#workspaceTree").classList.add("empty-state");
  $("#workspaceTree").textContent = "Import thư mục Spine từ File > Import Data (Ctrl+I).";
  $("#workspaceTimeline").replaceChildren();
  $("#workspaceTimeline").classList.add("empty-state");
  $("#workspaceTimeline").textContent = "Chọn animation để xem keyframe.";
  $("#timelineRuler").replaceChildren();
  timelineCurrentTime = 0;
  updateTimelineReadout();
  $("#workspaceStatus").textContent = "Vào File > Import Data (Ctrl+I) và chọn thư mục Spine để mở workspace.";
  $("#workspaceSelection").textContent = "Chưa chọn đối tượng";
  selectedBoneName = "";
  selectedSlotName = "";
  selectedConstraintId = "";
  selectedMeshId = "";
  elements.previewAnimation.replaceChildren();
  elements.workspaceAnimation.replaceChildren();
  if (typeof resetAnimationRecycledPicker === "function") resetAnimationRecycledPicker();
  $("#constraintProperty").replaceChildren();
  $("#timelineSelect").replaceChildren();
  $("#keyframeProperty").replaceChildren();
  $("#constraintProperty").disabled = true;
  $("#constraintValue").disabled = true;
  $("#meshComponent").disabled = true;
  $("#meshValue").disabled = true;
  $("#timelineSelect").disabled = true;
  $("#keyframeIndex").disabled = true;
  $("#keyframeProperty").disabled = true;
  $("#keyframeValue").disabled = true;
  elements.previewAnimation.disabled = true;
  elements.workspaceAnimation.disabled = true;
  $("#applySlotEdit").disabled = true;
  $("#applyConstraintEdit").disabled = true;
  $("#applyMeshEdit").disabled = true;
  $("#applyKeyframeEdit").disabled = true;
  elements.previewToggle.disabled = true;
  elements.workspacePlay.disabled = true;
  $("#undoBtn").disabled = true;
  $("#redoBtn").disabled = true;
  $("#topSkinsBadge").textContent = "0";
  updateAutoKeyUi();
  updateEditorTools();
  drawEmptyPreview();
}

function buildSkinTree(skins) {
  const root = { name: "", folders: new Map(), skins: [] };
  for (const skin of skins) {
    const parts = skin.name.split("/").filter(p => p.trim().length > 0);
    if (parts.length <= 1) {
      root.skins.push({ skin, displayName: skin.name });
    } else {
      let current = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const folderName = parts[i];
        if (!current.folders.has(folderName)) {
          current.folders.set(folderName, { name: folderName, folders: new Map(), skins: [] });
        }
        current = current.folders.get(folderName);
      }
      current.skins.push({ skin, displayName: parts[parts.length - 1] });
    }
  }
  return root;
}

function countSkinsInTreeNode(node) {
  let count = node.skins.length;
  for (const child of node.folders.values()) {
    count += countSkinsInTreeNode(child);
  }
  return count;
}

async function applyActiveSkins(skipSeek = false) {
  if (!currentSummary) return;
  const skinNames = Array.from(activeSkinNames);
  const keepPlaying = previewing;
  try {
    const frame = await invoke("set_active_skins", {
      input: requireInput(),
      atlas: selectedAtlas(),
      skinNames,
      reapplyAnimation: keepPlaying,
    });
    if (frame && frame.batches) {
      if (frame.bones) syncSummaryBones(frame.bones);
      lastBatches = frame.batches;
      renderWorkspaceTree(currentSummary);
      if (!skipSeek) {
        if (keepPlaying) {
          drawFrame(lastBatches);
        } else if (poseMode === "animate" && elements.workspaceAnimation?.value) {
          await seekTimeline(timelineCurrentTime);
        } else {
          drawFrame(lastBatches);
        }
      }
    }
  } catch (error) {
    setMessage(`Lỗi apply skins: ${error}`, true);
  }
}

function renderSkinTreeNode(node, container, depth = 0) {
  const sortedFolders = Array.from(node.folders.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [folderName, folderNode] of sortedFolders) {
    const folderEl = document.createElement("div");
    folderEl.className = "skin-folder";

    const headerEl = document.createElement("div");
    headerEl.className = "skin-folder-header";
    headerEl.style.paddingLeft = `${depth * 12 + 6}px`;

    const chevronEl = document.createElement("span");
    chevronEl.className = "skin-folder-chevron";
    chevronEl.textContent = "▼";

    const iconEl = document.createElement("span");
    iconEl.className = "skin-folder-icon";
    iconEl.textContent = "📂";

    const nameEl = document.createElement("span");
    nameEl.className = "skin-folder-name";
    nameEl.textContent = folderName;

    const countEl = document.createElement("span");
    countEl.className = "skin-folder-count";
    countEl.textContent = String(countSkinsInTreeNode(folderNode));

    headerEl.append(chevronEl, iconEl, nameEl, countEl);

    const childrenEl = document.createElement("div");
    childrenEl.className = "skin-folder-children";

    headerEl.addEventListener("click", () => {
      const isCollapsed = childrenEl.classList.toggle("collapsed");
      chevronEl.textContent = isCollapsed ? "▶" : "▼";
      iconEl.textContent = isCollapsed ? "📁" : "📂";
    });

    folderEl.append(headerEl, childrenEl);
    container.append(folderEl);

    renderSkinTreeNode(folderNode, childrenEl, depth + 1);
  }

  for (const { skin, displayName } of node.skins) {
    const item = document.createElement("div");
    item.className = "skin-tab-item";
    item.style.paddingLeft = `${depth * 12 + 8}px`;
    item.classList.toggle("active-applied", activeSkinNames.has(skin.name));

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "skin-checkbox";
    checkbox.checked = activeSkinNames.has(skin.name);
    checkbox.title = "Bật/tắt apply skin";

    const syncCheck = async () => {
      if (checkbox.checked) {
        activeSkinNames.add(skin.name);
      } else {
        activeSkinNames.delete(skin.name);
      }
      item.classList.toggle("active-applied", checkbox.checked);
      await applyActiveSkins();
    };

    checkbox.addEventListener("click", e => e.stopPropagation());
    checkbox.addEventListener("change", syncCheck);

    const nameSpan = document.createElement("span");
    nameSpan.className = "skin-name";
    nameSpan.textContent = displayName;
    nameSpan.title = skin.name;

    const countSmall = document.createElement("small");
    countSmall.textContent = skin.attachments_available
      ? `${skin.attachment_count}`
      : "";

    item.append(checkbox, nameSpan, countSmall);

    item.addEventListener("click", async () => {
      checkbox.checked = !checkbox.checked;
      await syncCheck();
    });

    container.append(item);
  }
}

function renderSkinBrowser(summary) {
  const skins = summary?.skins ?? [];
  const list = $("#skinTabList");
  $("#skinTabCount").textContent = String(skins.length);
  $("#dockSkinsBadge").textContent = String(skins.length);
  list.replaceChildren();
  list.classList.toggle("empty-state", skins.length === 0);
  if (!skins.length) {
    list.textContent = "Không tìm thấy skin trong skeleton.";
    activeSkinNames.clear();
    return;
  }
  if (activeSkinNames.size === 0) {
    if (skins.some(s => s.name === "default")) {
      activeSkinNames.add("default");
    } else {
      activeSkinNames.add(skins[0].name);
    }
  }

  const tree = buildSkinTree(skins);
  renderSkinTreeNode(tree, list, 0);
}

function updateSelect(select, entries, getValue, getLabel, selectedValue) {
  select.replaceChildren();
  for (const entry of entries) {
    const option = document.createElement("option");
    option.value = getValue(entry);
    option.textContent = getLabel(entry);
    select.append(option);
  }
  if (selectedValue && entries.some(entry => getValue(entry) === selectedValue)) {
    select.value = selectedValue;
  }
  select.disabled = entries.length === 0;
}

function syncSelectedKey(entries, getValue, currentValue) {
  return entries.some(entry => getValue(entry) === currentValue)
    ? currentValue
    : (entries[0] ? getValue(entries[0]) : "");
}

function selectedConstraint() {
  return currentSummary?.constraints.find(item => item.id === selectedConstraintId) ?? null;
}

function updateConstraintEditor() {
  const constraint = selectedConstraint();
  const fields = constraint?.fields ?? [];
  updateSelect(
    $("#constraintProperty"),
    fields,
    field => field.name,
    field => field.name,
    $("#constraintProperty").value,
  );
  const field = fields.find(item => item.name === $("#constraintProperty").value);
  const editable = Boolean(currentSummary?.editable && constraint && field);
  $("#constraintProperty").disabled = !editable;
  $("#constraintValue").disabled = !editable;
  $("#applyConstraintEdit").disabled = !editable;
  $("#constraintValue").value = field
    ? typeof field.value === "string" ? field.value : JSON.stringify(field.value)
    : "";
}

function selectedMesh() {
  return currentSummary?.meshes.find(mesh => mesh.id === selectedMeshId) ?? null;
}

function updateMeshEditor() {
  const attTarget = typeof editorSelection === "object" && editorSelection?.type === "attachment"
    ? selectedAttachmentTarget()
    : null;
  const mesh = attTarget?.meshInfo ?? selectedMesh();
  const allowedBySelection = Boolean(attTarget);
  const editable = Boolean(currentSummary?.editable && allowedBySelection && mesh?.editable);
  $("#meshComponent").disabled = !editable;
  $("#meshValue").disabled = !editable;
  $("#applyMeshEdit").disabled = !editable;
  $("#meshComponent").max = mesh ? Math.max(mesh.vertex_count * 2 - 1, 0) : 0;
  if (!allowedBySelection) {
    $("#meshHint").textContent = "Chỉ áp dụng mesh (tạo/xóa/chỉnh sửa) cho attachment đang chọn.";
  } else if (!mesh) {
    $("#meshHint").textContent = "Attachment này chưa phải mesh. Bấm 'Auto Mesh' bên trên để tạo mesh.";
  } else if (!mesh.editable) {
    $("#meshHint").textContent = "Weighted mesh đang ở chế độ chỉ xem; unweighted mesh mới cho phép sửa component X/Y.";
  } else {
    $("#meshHint").textContent = "Chỉnh một scalar component trong mảng vertices (X/Y xen kẽ).";
  }
}

function selectedTimeline() {
  return currentSummary?.timelines.find(timeline => timeline.id === $("#timelineSelect").value) ?? null;
}

function updateKeyframeEditor() {
  const timeline = selectedTimeline();
  const frameIndex = Number($("#keyframeIndex").value) || 0;
  const frame = timeline?.frames[frameIndex];
  const properties = frame && typeof frame === "object" ? Object.keys(frame) : [];
  const previousProperty = $("#keyframeProperty").value;
  updateSelect(
    $("#keyframeProperty"),
    properties,
    property => property,
    property => property,
    previousProperty,
  );
  const property = $("#keyframeProperty").value;
  const value = frame?.[property];
  const editable = Boolean(currentSummary?.editable && timeline && property);
  $("#keyframeIndex").disabled = !timeline;
  $("#keyframeIndex").max = timeline ? timeline.keyframe_count - 1 : 0;
  $("#keyframeProperty").disabled = !editable;
  $("#keyframeValue").disabled = !editable;
  $("#applyKeyframeEdit").disabled = !editable;
  $("#keyframeValue").value = value === undefined
    ? ""
    : typeof value === "string" ? value : JSON.stringify(value);
  const kfView = $("#inspectorKeyframeView");
  if (kfView) {
    const showKf = Boolean(poseMode === "animate" && currentSummary && selectedKeyframes.length > 0);
    kfView.classList.toggle("hidden", !showKf);
  }
}

let attEditMeshExpanded = false;

function findAttachmentDetail(skin, slot, name) {
  const details = currentSummary?.attachment_details ?? [];
  return details.find(d => d.skin === skin && d.slot === slot && d.name === name)
    ?? details.find(d => d.slot === slot && d.name === name)
    ?? null;
}

function parseRgbaHexToInputs(hex, fallbackHex = "ffffffff") {
  const clean = String(hex || fallbackHex).replace(/^#/, "").trim();
  const padded = clean.length === 6 ? `${clean}ff` : (clean.length === 8 ? clean : fallbackHex);
  const rgb = `#${padded.slice(0, 6).toLowerCase()}`;
  const alphaByte = parseInt(padded.slice(6, 8), 16);
  const alpha = Number.isFinite(alphaByte) ? Math.round((alphaByte / 255) * 100) / 100 : 1;
  return { rgb, alpha };
}

function inputsToRgbaHex(rgb, alpha) {
  const cleanRgb = String(rgb || "#ffffff").replace(/^#/, "").slice(0, 6).padEnd(6, "f").toLowerCase();
  const a = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  const aHex = Math.round(a * 255).toString(16).padStart(2, "0");
  return `${cleanRgb}${aHex}`;
}

function transformModeToChecks(mode) {
  switch (mode || "normal") {
    case "onlyTranslation":
      return { rotation: false, scale: false, reflection: false };
    case "noRotationOrReflection":
      return { rotation: false, scale: true, reflection: false };
    case "noScale":
      return { rotation: true, scale: false, reflection: true };
    case "noScaleOrReflection":
      return { rotation: true, scale: false, reflection: false };
    default:
      return { rotation: true, scale: true, reflection: true };
  }
}

function checksToTransformMode(rot, scale, reflect) {
  if (!rot && !scale) return "onlyTranslation";
  if (!rot) return "noRotationOrReflection";
  if (!scale && reflect) return "noScale";
  if (!scale && !reflect) return "noScaleOrReflection";
  return "normal";
}

function syncWorkspaceOptionDots() {
  for (const dot of document.querySelectorAll(".opt-dot")) {
    const group = dot.dataset.optGroup;
    const key = dot.dataset.optKey;
    const val = Boolean(workspaceOptions[group]?.[key]);
    dot.classList.toggle("active", val);
    dot.setAttribute("aria-pressed", String(val));
  }
  if ($("#inspAttOptSelect")) $("#inspAttOptSelect").checked = workspaceOptions.images.selectable;
  if ($("#inspAttOptName")) $("#inspAttOptName").checked = workspaceOptions.images.showName;
  if ($("#inspBoneOptSelect")) $("#inspBoneOptSelect").checked = workspaceOptions.bones.selectable;
  if ($("#inspBoneOptName")) $("#inspBoneOptName").checked = workspaceOptions.bones.showName;
}

function uniqueAnimationName() {
  const existing = new Set((currentSummary?.animations ?? []).map(a => a.name));
  if (!existing.has("animation")) return "animation";
  let idx = 2;
  while (existing.has(`animation${idx}`)) idx += 1;
  return `animation${idx}`;
}

function openBoneCreateModal(geometry) {
  pendingBoneCreate = geometry;
  const modal = $("#boneCreateModal");
  const label = $("#boneCreateLabel");
  const input = $("#boneCreateNameInput");
  if (!modal || !input) return;
  if (label) label.textContent = "Enter a new name for the bone:";
  input.value = uniqueBoneName();
  namePromptHandler = async name => {
    const summary = await invoke("edit_bone_structure", {
      input: requireInput(),
      atlas: selectedAtlas(),
      operation: "create",
      name,
      parent: geometry.parentName,
      x: geometry.x,
      y: geometry.y,
      rotation: geometry.rotation,
      length: geometry.length,
    });
    pendingBoneCreate = null;
    namePromptHandler = null;
    modal.classList.add("hidden");
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectBone(summary.bones.find(b => b.name === name));
    setMessage(`Đã tạo bone "${name}".`);
  };
  modal.classList.remove("hidden");
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function openAnimationCreateModal() {
  if (!currentSummary?.editable) return;
  pendingBoneCreate = null;
  const modal = $("#boneCreateModal");
  const label = $("#boneCreateLabel");
  const input = $("#boneCreateNameInput");
  if (!modal || !input) return;
  if (label) label.textContent = "Enter a new name for the animation:";
  input.value = uniqueAnimationName();
  namePromptHandler = async name => {
    const summary = await invoke("create_animation", {
      input: requireInput(),
      atlas: selectedAtlas(),
      name,
    });
    namePromptHandler = null;
    modal.classList.add("hidden");
    renderSummary(summary);
    elements.workspaceAnimation.value = name;
    lastSelectedAnimation = name;
    if (typeof syncAnimationTriggerLabel === "function") syncAnimationTriggerLabel();
    refreshAnimationTimelines(!previewing);
    setMessage(`Đã tạo animation "${name}".`);
  };
  modal.classList.remove("hidden");
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function cancelBoneCreate() {
  pendingBoneCreate = null;
  namePromptHandler = null;
  $("#boneCreateModal")?.classList.add("hidden");
  drawFrame(lastBatches);
}

async function confirmBoneCreate() {
  const input = $("#boneCreateNameInput");
  if (!input || !namePromptHandler) return;
  const name = input.value.trim();
  if (!name) {
    setMessage("Tên không được để trống.", true);
    input.focus();
    return;
  }
  try {
    await namePromptHandler(name);
  } catch (error) {
    setMessage(String(error), true);
    input.focus();
    input.select();
  }
}

function openInspectorModal({ title, fields, onConfirm }) {
  const modal = $("#inspectorActionModal");
  const label = $("#inspectorModalLabel");
  const host = $("#inspectorModalFields");
  if (!modal || !label || !host) return;
  label.textContent = title;
  host.replaceChildren();
  for (const field of fields) {
    if (field.label) {
      const lbl = document.createElement("label");
      lbl.textContent = field.label;
      if (field.id) lbl.setAttribute("for", field.id);
      host.append(lbl);
    }
    let ctrl;
    if (field.type === "select") {
      ctrl = document.createElement("select");
      for (const opt of field.options ?? []) {
        const o = document.createElement("option");
        o.value = opt.value;
        o.textContent = opt.label;
        ctrl.append(o);
      }
      if (field.value !== undefined) ctrl.value = field.value;
    } else {
      ctrl = document.createElement("input");
      ctrl.type = field.type || "text";
      if (field.placeholder) ctrl.placeholder = field.placeholder;
      if (field.value !== undefined) ctrl.value = field.value;
    }
    if (field.id) ctrl.id = field.id;
    host.append(ctrl);
  }
  inspectorModalHandler = onConfirm;
  modal.classList.remove("hidden");
  const firstCtrl = host.querySelector("input, select");
  requestAnimationFrame(() => {
    firstCtrl?.focus();
    if (firstCtrl?.select) firstCtrl.select();
  });
}

function closeInspectorModal() {
  inspectorModalHandler = null;
  $("#inspectorActionModal")?.classList.add("hidden");
  $("#inspectorModalFields")?.replaceChildren();
}

function updateInspectorPanel() {
  const drawer = $("#inspectorDrawer");
  const emptyEl = $("#inspectorEmptyState");
  const attView = $("#inspectorAttachmentView");
  const boneView = $("#inspectorBoneView");
  const slotView = $("#inspectorSlotView");
  const conView = $("#inspectorConstraintView");
  const kfView = $("#inspectorKeyframeView");
  const summaryTitle = $("#inspectorSummaryTitle");

  emptyEl?.classList.add("hidden");
  attView?.classList.add("hidden");
  boneView?.classList.add("hidden");
  slotView?.classList.add("hidden");
  conView?.classList.add("hidden");
  $("#inspBoneNewMenu")?.classList.add("hidden");
  $("#inspBoneNewBtn")?.classList.remove("open");
  $("#inspBoneNewBtn")?.setAttribute("aria-expanded", "false");

  const showInspector = Boolean(
    currentSummary && (editorSelection?.type === "attachment" || editorSelection?.type === "bone"),
  );
  drawer?.classList.toggle("hidden", !showInspector);
  const showKf = Boolean(showInspector && poseMode === "animate" && selectedKeyframes.length > 0);
  kfView?.classList.toggle("hidden", !showKf);

  if (!showInspector) {
    if (summaryTitle) summaryTitle.textContent = "Properties";
    return;
  }

  const canEdit = Boolean(currentSummary.editable && !previewing);

  if (editorSelection.type === "attachment") {
    const att = selectedAttachmentTarget();
    if (!att) {
      emptyEl?.classList.remove("hidden");
      return;
    }
    attView?.classList.remove("hidden");
    const kindName = att.kind === "mesh" ? "Mesh" : (att.kind === "linkedmesh" ? "LinkedMesh" : "Region");
    if (summaryTitle) summaryTitle.textContent = `${kindName}: ${att.name}`;
    $("#inspAttHeaderTitle").textContent = `${kindName}: ${att.name}`;
    const detail = findAttachmentDetail(att.skin, att.slot, att.name);

    const pathInput = $("#inspAttPath");
    pathInput.value = detail?.path ?? "";
    pathInput.placeholder = `<${att.name}>`;
    pathInput.disabled = !canEdit;

    $("#inspAttOptSelect").checked = workspaceOptions.images.selectable;
    $("#inspAttOptName").checked = workspaceOptions.images.showName;
    $("#inspAttOptExport").checked = detail?.export ?? true;
    $("#inspAttOptExport").disabled = !canEdit;

    const isMeshKind = att.kind === "mesh" || att.kind === "linkedmesh";
    $("#inspAttOptMesh").checked = isMeshKind;
    $("#inspAttOptMesh").disabled = !canEdit;

    const { rgb, alpha } = parseRgbaHexToInputs(detail?.color, "ffffffff");
    $("#inspAttColor").value = rgb;
    $("#inspAttColor").disabled = !canEdit;
    $("#inspAttAlpha").value = String(alpha);
    $("#inspAttAlpha").disabled = !canEdit;

    $("#inspAttDupBtn").disabled = !canEdit;
    $("#inspAttRenameBtn").disabled = !canEdit;
    $("#inspAttDeleteBtn").disabled = !canEdit;
    $("#inspAttResetBtn").disabled = !canEdit || att.kind === "linkedmesh";
    $("#inspAttSetParentBtn").disabled = !canEdit;

    const canOpenEditMesh = Boolean(canEdit && att.kind !== "linkedmesh" && att.meshInfo?.editable !== false);
    const editMeshBtn = $("#inspAttEditMeshBtn");
    editMeshBtn.disabled = !canOpenEditMesh;
    const isExpanded = canOpenEditMesh && (attEditMeshExpanded || activeTool === "mesh");
    editMeshBtn.classList.toggle("active", isExpanded);
    $("#inspAttEditMeshSection")?.classList.toggle("hidden", !isExpanded);

    const vertBtn = $("#inspMeshVertToolBtn");
    const canVertTool = Boolean(canEdit && att.kind === "mesh" && att.meshInfo?.editable);
    if (vertBtn) {
      vertBtn.disabled = !canVertTool;
      vertBtn.classList.toggle("active", activeTool === "mesh");
      vertBtn.textContent = activeTool === "mesh" ? "Đang kéo đỉnh" : "Kéo đỉnh";
    }
    $("#autoMeshBtn").disabled = !canOpenEditMesh;
    $("#deleteMeshBtn").disabled = !Boolean(canEdit && isMeshKind);
    updateMeshEditor();
    return;
  }

  if (editorSelection.type === "bone") {
    const bone = currentBone();
    if (!bone) {
      emptyEl?.classList.remove("hidden");
      return;
    }
    boneView?.classList.remove("hidden");
    if (summaryTitle) summaryTitle.textContent = `Bone: ${bone.name}`;
    $("#inspBoneHeaderTitle").textContent = `Bone: ${bone.name}`;

    const mode = currentSummary.bone_transforms?.[bone.name] ?? "normal";
    const checks = transformModeToChecks(mode);
    $("#inspBoneInhRot").checked = checks.rotation;
    $("#inspBoneInhScale").checked = checks.scale;
    $("#inspBoneInhReflect").checked = checks.reflection;
    $("#inspBoneInhRot").disabled = !canEdit;
    $("#inspBoneInhScale").disabled = !canEdit;
    $("#inspBoneInhReflect").disabled = !canEdit;

    const lenInput = $("#inspBoneLength");
    if (document.activeElement !== lenInput) {
      lenInput.value = Number(bone.length ?? 0).toFixed(2);
    }
    lenInput.disabled = !canEdit;

    $("#inspBoneShapeIco").textContent = bone.ik ? "⋀" : ((bone.length ?? 0) > 0.001 ? "╱" : "⌖");
    $("#inspBoneOptName").checked = workspaceOptions.bones.showName;
    $("#inspBoneOptSelect").checked = workspaceOptions.bones.selectable;

    const { rgb, alpha } = parseRgbaHexToInputs(bone.color, "9b9b9bff");
    $("#inspBoneColor").value = rgb;
    $("#inspBoneColor").disabled = !canEdit;
    $("#inspBoneAlpha").value = String(alpha);
    $("#inspBoneAlpha").disabled = !canEdit;

    $("#inspBoneSetParentBtn").disabled = !canEdit;
    $("#inspBoneRenameBtn").disabled = !canEdit;
    $("#inspBoneDeleteBtn").disabled = !canEdit || selectedBoneNames.size !== 1;
    $("#inspBoneNewBtn").disabled = !canEdit || selectedBoneNames.size !== 1;
    return;
  }

  if (editorSelection.type === "slot") {
    const slot = currentSummary.slots.find(s => s.name === editorSelection.key) ?? null;
    if (!slot) {
      emptyEl?.classList.remove("hidden");
      return;
    }
    slotView?.classList.remove("hidden");
    if (summaryTitle) summaryTitle.textContent = `Slot: ${slot.name}`;
    $("#inspSlotHeaderTitle").textContent = `Slot: ${slot.name}`;
    updateSelect($("#inspSlotBone"), currentSummary.bones, b => b.name, b => b.name, slot.bone_name);
    $("#inspSlotBone").disabled = !canEdit;
    $("#slotColor").disabled = !canEdit;
    $("#slotAlpha").disabled = !canEdit;
    $("#slotAttachment").disabled = !canEdit;
    updateSlotEditor();
    return;
  }

  if (editorSelection.type === "constraint") {
    const constraint = currentSummary.constraints.find(c => c.id === editorSelection.key) ?? null;
    if (!constraint) {
      emptyEl?.classList.remove("hidden");
      return;
    }
    conView?.classList.remove("hidden");
    if (summaryTitle) summaryTitle.textContent = `${constraint.kind}: ${constraint.name}`;
    $("#inspConstraintHeaderTitle").textContent = `${constraint.kind}: ${constraint.name}`;
    $("#inspConstraintDeleteBtn").disabled = !canEdit;
    updateConstraintEditor();
    return;
  }

  if (!showKf) emptyEl?.classList.remove("hidden");
}

const TIMELINE_PAD_LEFT = 12;
const TIMELINE_PAD_RIGHT = 96;
const TIMELINE_MIN_PX_PER_FRAME = 3;
const TIMELINE_MAX_PX_PER_FRAME = 46;
let timelinePxPerFrame = 16;
let timelineDisplayHorizonFrames = 90;
let lastTimelineRulerWindow = null;
let timelineScrollRaf = 0;

function timelineFrameToPx(frame) {
  return TIMELINE_PAD_LEFT + Math.max(0, frame) * timelinePxPerFrame;
}

function timelineFrameLeftCss(frame) {
  return `${timelineFrameToPx(frame)}px`;
}

function timelineClientXToFrame(el, clientX) {
  const rect = el.getBoundingClientRect();
  return Math.max(0, Math.round((clientX - rect.left - TIMELINE_PAD_LEFT) / timelinePxPerFrame));
}

function lastKeyframeInfo(animation, allTimelines = currentSummary?.timelines?.filter(item => item.animation === animation) ?? []) {
  let maxKeyTime = 0;
  let hasAnyKey = false;
  for (const timeline of allTimelines) {
    for (const frame of timeline.frames ?? []) {
      const t = Number(frame.time) || 0;
      if (!hasAnyKey || t > maxKeyTime) maxKeyTime = t;
      hasAnyKey = true;
    }
  }
  const animationInfo = currentSummary?.animations?.find(item => item.name === animation);
  const animDuration = Number(animationInfo?.duration) || 0;
  return {
    hasAnyKey,
    lastKeyTime: hasAnyKey ? maxKeyTime : 0,
    animDuration,
  };
}

function timelineZoomSteps(pxPerFrame = timelinePxPerFrame) {
  if (pxPerFrame >= 28) return { majorStep: 1, minorStep: 1 };
  if (pxPerFrame >= 13) return { majorStep: 5, minorStep: 1 };
  if (pxPerFrame >= 6.5) return { majorStep: 10, minorStep: 2 };
  if (pxPerFrame >= 3.8) return { majorStep: 15, minorStep: 5 };
  return { majorStep: 30, minorStep: 10 };
}

function timelineMetrics(animation = elements.workspaceAnimation?.value) {
  const allTimelines = currentSummary?.timelines.filter(item => item.animation === animation) ?? [];
  const fps = Math.max(1, Math.min(60, Number($("#previewFps").value) || 30));
  const { hasAnyKey, lastKeyTime, animDuration } = lastKeyframeInfo(animation, allTimelines);
  const duration = hasAnyKey ? lastKeyTime : Math.max(animDuration, 0);
  const totalFrames = hasAnyKey
    ? Math.max(0, Math.round(lastKeyTime * fps))
    : Math.max(0, Math.round(animDuration * fps));
  const layerEl = $(".layer-timeline");
  const trackViewportW = Math.max(360, (layerEl?.clientWidth || 720) - 205);
  const currentFrame = Math.max(0, Math.round(timelineCurrentTime * fps));
  const scrollRightFrames = layerEl
    ? Math.ceil((layerEl.scrollLeft + trackViewportW) / timelinePxPerFrame) + 30
    : 0;
  const minVisibleFrames = Math.ceil(trackViewportW / timelinePxPerFrame) + 20;
  const displayFrames = Math.max(
    timelineDisplayHorizonFrames,
    totalFrames + 25,
    currentFrame + 20,
    minVisibleFrames,
    scrollRightFrames,
  );
  timelineDisplayHorizonFrames = Math.max(timelineDisplayHorizonFrames, displayFrames);
  const trackWidthPx = Math.max(
    trackViewportW,
    Math.ceil(TIMELINE_PAD_LEFT + displayFrames * timelinePxPerFrame + TIMELINE_PAD_RIGHT),
  );
  return {
    allTimelines,
    duration,
    hasAnyKey,
    lastKeyTime,
    animDuration,
    fps,
    totalFrames,
    displayFrames,
    trackWidthPx,
    spanDuration: totalFrames / fps,
  };
}

function visibleTimelineFrameRange(displayFrames) {
  const layerEl = $(".layer-timeline");
  if (!layerEl) {
    return { visStart: 0, visEnd: Math.min(displayFrames, 120) };
  }
  const trackViewportW = Math.max(360, (layerEl.clientWidth || 720) - 205);
  const visStart = Math.max(0, Math.floor((layerEl.scrollLeft - TIMELINE_PAD_LEFT) / timelinePxPerFrame) - 16);
  const visEnd = Math.min(displayFrames, Math.ceil((layerEl.scrollLeft + trackViewportW) / timelinePxPerFrame) + 24);
  return { visStart, visEnd: Math.max(visStart, visEnd) };
}

function renderVisibleRulerAndGuides(metrics = timelineMetrics(), force = false) {
  const layerEl = $(".layer-timeline");
  const ruler = $("#timelineRuler");
  if (!ruler) return;
  if (layerEl) {
    layerEl.style.setProperty("--timeline-track-width", `${metrics.trackWidthPx}px`);
  }
  const { visStart, visEnd } = visibleTimelineFrameRange(metrics.displayFrames);
  const { majorStep, minorStep } = timelineZoomSteps(timelinePxPerFrame);
  if (
    !force
    && lastTimelineRulerWindow
    && visStart >= lastTimelineRulerWindow.visStart
    && visEnd <= lastTimelineRulerWindow.visEnd
    && lastTimelineRulerWindow.pxPerFrame === timelinePxPerFrame
    && lastTimelineRulerWindow.totalFrames === metrics.totalFrames
    && lastTimelineRulerWindow.hasAnyKey === metrics.hasAnyKey
  ) {
    return;
  }
  const renderStart = Math.max(0, visStart - majorStep);
  const renderEnd = Math.min(metrics.displayFrames, visEnd + majorStep);
  lastTimelineRulerWindow = {
    visStart: Math.max(0, visStart - 4),
    visEnd: Math.min(metrics.displayFrames, visEnd + 4),
    renderStart,
    renderEnd,
    pxPerFrame: timelinePxPerFrame,
    totalFrames: metrics.totalFrames,
    hasAnyKey: metrics.hasAnyKey,
  };

  ruler.replaceChildren();
  const firstMinor = Math.floor(renderStart / minorStep) * minorStep;
  for (let f = firstMinor; f <= renderEnd; f += minorStep) {
    const x = timelineFrameToPx(f);
    if (f % majorStep === 0) {
      const tick = document.createElement("span");
      tick.className = "ruler-tick";
      tick.textContent = `${f}`;
      tick.style.left = `${x}px`;
      ruler.append(tick);
    } else {
      const minor = document.createElement("span");
      minor.className = "ruler-minor-tick";
      minor.style.left = `${x}px`;
      ruler.append(minor);
    }
  }
  if (metrics.hasAnyKey) {
    const endMarker = document.createElement("span");
    endMarker.className = "timeline-end-marker";
    endMarker.style.left = timelineFrameLeftCss(metrics.totalFrames);
    endMarker.title = `Key cuối: Frame ${metrics.totalFrames}`;
    ruler.append(endMarker);
  }
  const rulerPlayhead = document.createElement("span");
  rulerPlayhead.className = "timeline-playhead";
  ruler.append(rulerPlayhead);

  const firstMajor = Math.floor(renderStart / majorStep) * majorStep;
  for (const guidesLayer of document.querySelectorAll(".timeline-guides-layer")) {
    guidesLayer.replaceChildren();
    for (let f = firstMajor; f <= renderEnd; f += majorStep) {
      const guide = document.createElement("span");
      guide.className = "timeline-grid-line";
      guide.style.left = timelineFrameLeftCss(f);
      guidesLayer.append(guide);
    }
    if (metrics.hasAnyKey) {
      const endMarker = document.createElement("span");
      endMarker.className = "timeline-end-marker";
      endMarker.style.left = timelineFrameLeftCss(metrics.totalFrames);
      guidesLayer.append(endMarker);
    }
  }
}

function ensurePlayheadVisibleInTimeline(metrics = timelineMetrics()) {
  const layerEl = $(".layer-timeline");
  if (!layerEl) return;
  const sidebarW = $(".layer-name-heading")?.getBoundingClientRect().width || 205;
  const viewW = Math.max(120, layerEl.clientWidth - sidebarW);
  const frameX = timelineFrameToPx(timelineCurrentTime * metrics.fps);
  if (frameX < layerEl.scrollLeft + 24) {
    layerEl.scrollLeft = Math.max(0, frameX - 48);
  } else if (frameX > layerEl.scrollLeft + viewW - 24) {
    layerEl.scrollLeft = Math.max(0, frameX - viewW + 64);
  }
}

function refreshAnimationTimelines(shouldSeek = false) {
  const animation = elements.workspaceAnimation.value || elements.previewAnimation.value;
  const previous = $("#timelineSelect").value;
  const allTimelines = currentSummary?.timelines.filter(item => item.animation === animation) ?? [];
  updateSelect(
    $("#timelineSelect"),
    allTimelines,
    item => item.id,
    item => `${item.label} (${item.keyframe_count})`,
    previous,
  );
  selectedMeshId = syncSelectedKey(currentSummary?.meshes ?? [], item => item.id, selectedMeshId);
  updateKeyframeEditor();
  updateKeyButtonsState();
  timelineCurrentTime = 0;
  timelineDisplayHorizonFrames = 90;
  lastTimelineRulerWindow = null;
  const layerEl = $(".layer-timeline");
  if (layerEl) layerEl.scrollLeft = 0;
  dirtyBoneProps.clear();
  renderWorkspaceTimeline(animation);
  if (shouldSeek && animation) {
    seekTimeline(0);
  }
}

function keyframeUid(timeline, index) {
  return `${timeline.id}\u0000${index}`;
}

function isKeyframeSelected(timeline, index) {
  return selectedKeyframeIds.has(keyframeUid(timeline, index));
}

function syncSelectedKeyframesVisuals(syncInspector = true) {
  const timelineContainer = $("#workspaceTimeline");
  const timelineButtons = timelineContainer?.querySelectorAll(".timeline-key") ?? [];
  for (const el of timelineButtons) {
    if (el._groupEntries) {
      const hitCount = el._groupEntries.filter(item => isKeyframeSelected(item.timeline, item.index)).length;
      el.classList.toggle("selected", hitCount > 0 && hitCount === el._groupEntries.length);
      el.classList.toggle("partial-selected", hitCount > 0 && hitCount < el._groupEntries.length);
    } else if (el._kfEntry) {
      el.classList.toggle("selected", isKeyframeSelected(el._kfEntry.timeline, el._kfEntry.index));
    }
  }

  if (syncInspector && selectedKeyframes.length > 0) {
    const primary = selectedKeyframes[selectedKeyframes.length - 1];
    $("#timelineSelect").value = primary.timeline.id;
    $("#keyframeIndex").value = String(primary.index);
    updateKeyframeEditor();
    $("#workspaceSelection").textContent = selectedKeyframes.length === 1
      ? primary.timeline.label
      : `Đã chọn ${selectedKeyframes.length} keyframes`;
  } else if (syncInspector) {
    $("#workspaceSelection").textContent = editorSelection?.type === "bone"
      ? `${selectedBoneNames.size} bone: ${[...selectedBoneNames].join(", ")}`
      : "Chưa chọn đối tượng";
  }
  updateKeyButtonsState();
}

function setSelectedKeyframes(items, { seek = false, syncInspector = true } = {}) {
  const dedup = new Map();
  for (const item of items) {
    if (!item?.timeline) continue;
    dedup.set(keyframeUid(item.timeline, item.index), item);
  }
  selectedKeyframes = [...dedup.values()];
  selectedKeyframeIds = new Set(dedup.keys());
  syncSelectedKeyframesVisuals(syncInspector);
  if (seek && selectedKeyframes.length > 0) {
    const last = selectedKeyframes[selectedKeyframes.length - 1];
    seekTimeline(last.time);
  }
}

function toggleSelectedKeyframes(items, additive = true) {
  const map = new Map(selectedKeyframes.map(it => [keyframeUid(it.timeline, it.index), it]));
  const uids = items.map(it => keyframeUid(it.timeline, it.index));
  const allAlready = uids.length > 0 && uids.every(u => map.has(u));
  if (!additive) {
    map.clear();
  }
  if (allAlready) {
    for (const u of uids) map.delete(u);
  } else {
    for (const it of items) map.set(keyframeUid(it.timeline, it.index), it);
  }
  selectedKeyframes = [...map.values()];
  selectedKeyframeIds = new Set(map.keys());
  syncSelectedKeyframesVisuals(true);
}

function reconcileSelectedKeyframes(animation) {
  if (!selectedKeyframes.length) return;
  const activeTimelines = new Map(
    (currentSummary?.timelines ?? [])
      .filter(t => t.animation === animation)
      .map(t => [t.id, t]),
  );
  const next = [];
  for (const item of selectedKeyframes) {
    const tl = activeTimelines.get(item.timeline.id);
    if (!tl || item.index < 0 || item.index >= tl.keyframe_count) continue;
    const f = tl.frames[item.index];
    const t = typeof f?.time === "number" ? f.time : item.time;
    next.push({ timeline: tl, frame: f, index: item.index, time: t });
  }
  selectedKeyframes = next;
  selectedKeyframeIds = new Set(next.map(it => keyframeUid(it.timeline, it.index)));
}

async function createKeyframesAtFrameForTrack(targetFrame, trackMeta) {
  if (!currentSummary?.editable || previewing) return;
  const animation = elements.workspaceAnimation?.value;
  if (!animation || animation === "__new__") return;
  const { fps } = timelineMetrics(animation);
  const targetTime = targetFrame / fps;
  await seekTimeline(targetTime);

  let boneNames = [];
  let props = [];
  if (trackMeta?.timeline?.path?.[0] === "bones") {
    boneNames = selectedBoneNames.has(trackMeta.timeline.path[1]) && selectedBoneNames.size > 1
      ? [...selectedBoneNames]
      : [trackMeta.timeline.path[1]];
    const prop = trackMeta.timeline.path[2];
    if (["rotate", "translate", "scale"].includes(prop)) {
      props = [prop];
    }
  } else if (trackMeta?.isGroup && trackMeta.timelines?.[0]?.path?.[0] === "bones") {
    const groupBone = trackMeta.timelines[0].path[1];
    boneNames = selectedBoneNames.has(groupBone) && selectedBoneNames.size > 1
      ? [...selectedBoneNames]
      : [groupBone];
    const groupProps = [...new Set(trackMeta.timelines.map(t => t.path[2]).filter(p => ["rotate", "translate", "scale"].includes(p)))];
    props = groupProps.length ? groupProps : ["rotate", "translate", "scale"];
  } else if (selectedBoneNames.size > 0) {
    boneNames = [...selectedBoneNames];
    props = ["rotate", "translate", "scale"];
  }
  if (!boneNames.length || !props.length) return;

  const entries = boneNames
    .map(name => currentSummary.bones.find(b => b.name === name))
    .filter(Boolean)
    .map(boneState => ({ boneState, props }));
  if (!entries.length) return;
  await saveMultipleBoneKeyframeProps(entries, { auto: false });
}

function renderWorkspaceTimeline(animation) {
  const container = $("#workspaceTimeline");
  container.replaceChildren();
  reconcileSelectedKeyframes(animation);
  const metrics = timelineMetrics(animation);
  const { allTimelines, duration, fps } = metrics;
  const hasSelectedBones = selectedBoneNames.size > 0;
  const timelines = hasSelectedBones
    ? allTimelines.filter(item => item.path[0] === "bones" && selectedBoneNames.has(item.path[1]))
    : allTimelines;
  container.classList.toggle("empty-state", timelines.length === 0);

  if (!timelines.length) {
    const emptyRow = document.createElement("div");
    emptyRow.className = "timeline-row";
    const emptySpacer = document.createElement("div");
    emptySpacer.className = "timeline-layer-label";
    emptySpacer.textContent = hasSelectedBones ? [...selectedBoneNames].join(", ") : "Timeline";
    const emptyTrack = document.createElement("div");
    emptyTrack.className = "timeline-empty-track";
    const guidesLayer = document.createElement("div");
    guidesLayer.className = "timeline-guides-layer";
    const emptyMsg = document.createElement("span");
    emptyMsg.className = "timeline-empty-msg";
    emptyMsg.textContent = !currentSummary?.editable
      ? "Keyframe data không thể khôi phục từ .skel bằng runtime hiện tại."
      : hasSelectedBones
        ? "Chưa có keyframe cho bone đang chọn. Double-click track hoặc dùng Auto Key / nút chìa khóa ở frame bất kỳ."
        : "Animation chưa có keyframe. Chọn bone rồi đặt key ở frame 0 hoặc frame bất kỳ.";
    const playhead = document.createElement("span");
    playhead.className = "timeline-playhead";
    emptyTrack.append(guidesLayer, emptyMsg, playhead);
    emptyTrack.addEventListener("pointerdown", scrubTimelineStart);
    emptyTrack.addEventListener("dblclick", event => {
      if (!currentSummary?.editable || previewing) return;
      const frame = timelineClientXToFrame(emptyTrack, event.clientX);
      createKeyframesAtFrameForTrack(frame, null);
    });
    emptyRow.append(emptySpacer, emptyTrack);
    container.append(emptyRow);
    renderVisibleRulerAndGuides(metrics, true);
    updateTimelineReadout(animation);
    return;
  }
  const groups = new Map();
  for (const timeline of timelines) {
    const targetPath = timeline.path.slice(0, -1);
    const groupKey = targetPath.join("/");
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        name: targetPath.at(-1) ?? timeline.label,
        timelines: [],
      });
    }
    groups.get(groupKey).timelines.push(timeline);
  }
  for (const group of groups.values()) {
    const groupRow = document.createElement("div");
    groupRow.className = "timeline-row timeline-group-row";
    groupRow.classList.toggle(
      "selected",
      group.timelines.some(timeline => timeline.id === $("#timelineSelect").value),
    );
    const groupLabel = document.createElement("button");
    groupLabel.type = "button";
    groupLabel.className = "timeline-group-label";
    groupLabel.textContent = group.name;
    groupLabel.title = group.timelines[0].path.slice(0, -1).join(" / ");
    groupLabel.addEventListener("click", () => selectTimeline(group.timelines[0], 0));

    const summaryBuckets = new Map();
    for (const timeline of group.timelines) {
      timeline.frames.forEach((frame, index) => {
        const time = typeof frame.time === "number"
          ? frame.time
          : (index === 0 || timeline.keyframe_count <= 1 ? 0 : duration * index / (timeline.keyframe_count - 1));
        const bucketKey = String(Math.round(time * fps));
        if (!summaryBuckets.has(bucketKey)) {
          summaryBuckets.set(bucketKey, {
            timeline,
            frame,
            index,
            time,
            groupEntries: [],
          });
        }
        summaryBuckets.get(bucketKey).groupEntries.push({ timeline, frame, index, time });
      });
    }
    const groupTrack = createTimelineTrack(
      [...summaryBuckets.values()],
      metrics,
      true,
      { isGroup: true, timelines: group.timelines },
    );
    groupRow.append(groupLabel, groupTrack);
    container.append(groupRow);

    for (const timeline of group.timelines) {
      const property = timeline.path.at(-1) ?? "keys";
      const row = document.createElement("div");
      row.className = "timeline-row";
      row.classList.toggle("selected", timeline.id === $("#timelineSelect").value);
      const label = document.createElement("button");
      label.type = "button";
      label.className = `timeline-layer-label timeline-property-label property-${timelinePropertyClass(property)}`;
      const icon = document.createElement("span");
      icon.className = "layer-icon";
      icon.textContent = timelinePropertyIcon(property);
      const title = document.createElement("span");
      title.textContent = timelinePropertyName(property);
      label.append(icon, title);
      label.title = timeline.label;
      label.addEventListener("click", () => selectTimeline(timeline, 0));
      const track = createTimelineTrack(
        timeline.frames.map((frame, index) => {
          const time = typeof frame.time === "number"
            ? frame.time
            : (index === 0 || timeline.keyframe_count <= 1 ? 0 : duration * index / (timeline.keyframe_count - 1));
          return { timeline, frame, index, time };
        }),
        metrics,
        false,
        { isGroup: false, timeline },
      );
      row.append(label, track);
      container.append(row);
    }
  }
  renderVisibleRulerAndGuides(metrics, true);
  syncSelectedKeyframesVisuals(false);
  updateTimelineReadout(animation);
}

function timelinePropertyName(property) {
  const names = {
    rotate: "Rotate",
    translate: "Translate",
    scale: "Scale",
    shear: "Shear",
    color: "Color",
    rgb: "Color",
    rgba: "Color",
    attachment: "Attachment",
    deform: "Deform",
    drawOrder: "Draw Order",
    sequence: "Sequence",
  };
  return names[property] ?? property.replace(/([A-Z])/g, " $1");
}

function timelinePropertyClass(property) {
  if (property === "rotate") return "rotate";
  if (property === "translate") return "translate";
  if (property === "scale") return "scale";
  return "other";
}

function timelinePropertyIcon(property) {
  if (property === "rotate") return "↻";
  if (property === "translate") return "✥";
  if (property === "scale") return "▧";
  return "◆";
}

function createTimelineTrack(entries, metrics, groupTrack = false, trackMeta = null) {
  const { duration, fps } = metrics;
  const track = document.createElement("div");
  track.className = `timeline-track${groupTrack ? " timeline-group-track" : ""}`;
  track.addEventListener("pointerdown", timelineTrackPointerDown);
  track.addEventListener("dblclick", event => {
    if (event.target.closest(".timeline-key")) return;
    if (!currentSummary?.editable || previewing) return;
    const frame = timelineClientXToFrame(track, event.clientX);
    createKeyframesAtFrameForTrack(frame, trackMeta);
  });

  const guidesLayer = document.createElement("div");
  guidesLayer.className = "timeline-guides-layer";
  track.append(guidesLayer);

  for (const entry of entries) {
    const { timeline, frame, index, groupEntries } = entry;
    const time = typeof entry.time === "number"
      ? entry.time
      : (typeof frame.time === "number"
        ? frame.time
        : (index === 0 || timeline.keyframe_count <= 1 ? 0 : duration * index / (timeline.keyframe_count - 1)));
    const key = document.createElement("button");
    key.type = "button";
    key.className = `timeline-key${groupTrack ? " timeline-group-key" : ` property-${timelinePropertyClass(timeline.path.at(-1) ?? "")}`}`;
    const frameNum = Math.round(time * fps);
    key.style.left = timelineFrameLeftCss(time * fps);

    if (groupTrack) {
      key._groupEntries = groupEntries;
      key.title = `${timeline.path.slice(0, -1).at(-1) ?? timeline.label} (${groupEntries.length} keys) · Frame ${frameNum} (${time.toFixed(3)}s) · Kéo để dời toàn bộ, Ctrl+Click để chọn thêm`;
    } else {
      key._kfEntry = { timeline, frame, index, time };
      key.title = `${timeline.label} · Frame ${frameNum} (${time.toFixed(3)}s) · Kéo để dời, Ctrl+Click chọn nhiều, Delete để xóa`;
    }
    key.setAttribute("aria-label", key.title);
    key.addEventListener("pointerdown", event => {
      event.stopPropagation();
      lastInteractionScope = "timeline";
      if (event.button !== 0) return;

      const ownItems = groupTrack
        ? groupEntries.map(g => ({ timeline: g.timeline, frame: g.frame, index: g.index, time: g.time }))
        : [{ timeline, frame, index, time }];

      if (event.ctrlKey || event.metaKey) {
        if (previewing) stopPreview();
        toggleSelectedKeyframes(ownItems, true);
        return;
      }

      if (currentSummary?.editable) {
        if (previewing) stopPreview();
        const partOfSelection = selectedKeyframes.length > 0 && (groupTrack
          ? ownItems.every(it => isKeyframeSelected(it.timeline, it.index))
          : isKeyframeSelected(timeline, index));
        const dragSource = partOfSelection ? selectedKeyframes : ownItems;
        const allKeyEls = [...($("#workspaceTimeline")?.querySelectorAll(".timeline-key") ?? [])];
        const dragUidSet = new Set(dragSource.map(it => keyframeUid(it.timeline, it.index)));
        const movingItems = dragSource.map(it => {
          const matchedEls = [];
          for (const el of allKeyEls) {
            if (el._kfEntry && keyframeUid(el._kfEntry.timeline, el._kfEntry.index) === keyframeUid(it.timeline, it.index)) {
              matchedEls.push(el);
            } else if (el._groupEntries && el._groupEntries.every(ge => dragUidSet.has(keyframeUid(ge.timeline, ge.index)))) {
              if (!matchedEls.includes(el)) matchedEls.push(el);
            }
          }
          return {
            timeline: it.timeline,
            index: it.index,
            origTime: it.time,
            origFrame: Math.round(it.time * fps),
            els: matchedEls,
          };
        });
        const minOrigFrame = Math.min(...movingItems.map(m => m.origFrame));
        keyDragState = {
          track,
          keyEl: key,
          startClientX: event.clientX,
          moved: false,
          anchorOrigFrame: frameNum,
          minOrigFrame,
          deltaFrames: 0,
          movingItems,
          ownItems,
          wasPartOfSelection: partOfSelection,
        };
        key.setPointerCapture?.(event.pointerId);
      } else {
        setSelectedKeyframes(ownItems, { seek: true, syncInspector: true });
      }
    });
    track.append(key);
  }
  const playhead = document.createElement("span");
  playhead.className = "timeline-playhead";
  track.append(playhead);
  return track;
}

function animationDuration(animation, timelines = []) {
  const { hasAnyKey, lastKeyTime, animDuration } = lastKeyframeInfo(animation, timelines);
  return hasAnyKey ? Math.max(lastKeyTime, 0.001) : Math.max(animDuration, 0.001);
}

function updateTimelineReadout(animation = elements.workspaceAnimation?.value) {
  const metrics = timelineMetrics(animation);
  const { fps, totalFrames } = metrics;
  timelineCurrentTime = Math.max(0, timelineCurrentTime);
  const currentFrame = Math.max(0, Math.round(timelineCurrentTime * fps));
  $("#timelineTime").textContent = `Frame ${currentFrame} / ${totalFrames}`;
  const playheadPx = timelineFrameToPx(timelineCurrentTime * fps);
  const layerEl = $(".layer-timeline");
  if (layerEl) {
    layerEl.style.setProperty("--playhead-x", `${playheadPx}px`);
    if (currentFrame + 16 >= metrics.displayFrames || !lastTimelineRulerWindow) {
      renderVisibleRulerAndGuides(metrics);
    }
  }
  updateKeyButtonsState();
}

let syncDockNavState = () => {};

function updatePoseModeUi() {
  const btn = $("#poseModeToggle");
  const isAnimate = poseMode === "animate";
  if (btn) {
    btn.textContent = isAnimate ? "Animate" : "Setup";
    btn.classList.toggle("animate-mode", isAnimate);
    btn.setAttribute("aria-pressed", String(isAnimate));
  }
  $("#dockedTimelinePanel")?.classList.toggle("mode-hidden", !isAnimate);
  $("#bottomResizer")?.classList.toggle("mode-hidden", !isAnimate);
  $("#toggleTimelineBtn")?.classList.toggle("mode-hidden", !isAnimate);
  $("#workspaceToolsPanel")?.classList.toggle("mode-hidden", isAnimate);
  const showInspector = Boolean(
    currentSummary && (editorSelection?.type === "attachment" || editorSelection?.type === "bone"),
  );
  $("#inspectorDrawer")?.classList.toggle("hidden", !showInspector);
  const showKf = Boolean(isAnimate && showInspector && selectedKeyframes.length > 0);
  $("#inspectorKeyframeView")?.classList.toggle("hidden", !showKf);
  syncDockNavState();
}

async function setPoseMode(mode, refreshPose = true) {
  const prev = poseMode;
  poseMode = mode;
  dirtyBoneProps.clear();
  if (mode !== "animate" && previewing) {
    stopPreview();
  }
  if (mode === "animate" && activeTool === "create-bone") {
    activeTool = "select";
  }
  if (mode === "animate" && prev !== "animate") {
    $("#dockedTimelinePanel")?.classList.remove("collapsed");
    $("#bottomResizer")?.classList.remove("collapsed");
  }
  updatePoseModeUi();
  if (mode === "animate" && elements.workspaceAnimation?.value) {
    renderWorkspaceTimeline(elements.workspaceAnimation.value);
  }
  resizeWorkspaceCanvas();
  if (!refreshPose || !currentSummary) {
    updateKeyButtonsState();
    return;
  }
  try {
    if (poseMode === "animate" && elements.workspaceAnimation?.value) {
      await seekTimeline(timelineCurrentTime);
    } else {
      await resetWorkspacePose();
      updateTransformControls();
      updateKeyButtonsState();
    }
  } catch (err) {
    console.warn(err);
  }
}

function findBoneKeyframeAtTime(animation, boneName, prop, time, fps) {
  const timeline = currentSummary?.timelines?.find(
    item => item.animation === animation
      && item.path[0] === "bones"
      && item.path[1] === boneName
      && item.path[2] === prop,
  );
  if (!timeline) return null;
  const targetFrame = Math.round(time * fps);
  const index = timeline.frames.findIndex(frame => {
    const t = Number(frame.time) || 0;
    return Math.abs(t - time) <= 0.0015 || Math.round(t * fps) === targetFrame;
  });
  return index >= 0 ? { timeline, index, frame: timeline.frames[index] } : null;
}

function markDirtyBoneProp(boneName, prop) {
  if (!boneName || poseMode !== "animate") return;
  if (!dirtyBoneProps.has(boneName)) dirtyBoneProps.set(boneName, new Set());
  dirtyBoneProps.get(boneName).add(prop);
}

function selectedBoneObjects() {
  if (!currentSummary?.bones) return [];
  const names = [...selectedBoneNames];
  return names
    .map(name => currentSummary.bones.find(b => b.name === name))
    .filter(Boolean);
}

function restoreBoneSelection(names, primaryName = null) {
  const validSet = new Set((currentSummary?.bones ?? []).map(b => b.name));
  const kept = names.filter(name => validSet.has(name));
  if (!kept.length) return;
  const primary = primaryName && validSet.has(primaryName) ? primaryName : kept[kept.length - 1];
  selectedBoneNames = new Set(kept);
  editorSelection = { type: "bone", key: primary };
  lastSelectedTreeBoneName = primary;
  updateBoneSelectionSummary();
}

function updateKeyButtonsState(bone = editorSelection?.type === "bone" ? currentBone() : null) {
  const animation = elements.workspaceAnimation?.value;
  const { fps } = timelineMetrics(animation);
  const selectedList = selectedBoneObjects();
  const targetBones = selectedList.length ? selectedList : (bone ? [bone] : []);
  const canKey = Boolean(currentSummary?.editable && targetBones.length > 0 && animation && animation !== "__new__" && !previewing);
  for (const button of document.querySelectorAll("[data-key-prop]")) {
    const prop = button.dataset.keyProp;
    button.disabled = !canKey;
    button.classList.remove("keyed", "dirty", "unkeyed");
    if (!canKey) {
      button.classList.add("unkeyed");
      continue;
    }
    const anyDirty = targetBones.some(item => dirtyBoneProps.get(item.name)?.has(prop));
    const allKeyed = targetBones.every(item => Boolean(findBoneKeyframeAtTime(animation, item.name, prop, timelineCurrentTime, fps)));
    if (anyDirty) {
      button.classList.add("dirty");
    } else if (allKeyed) {
      button.classList.add("keyed");
    } else {
      button.classList.add("unkeyed");
    }
  }
  const delBtn = $("#deleteKeyframeBtn");
  if (delBtn) {
    const hasSelectedMulti = selectedKeyframes.some(
      it => it.timeline && Number.isInteger(it.index) && it.index >= 0 && it.index < it.timeline.keyframe_count,
    );
    const selTl = selectedTimeline();
    const idx = Number($("#keyframeIndex").value);
    const hasSingle = Boolean(selTl && Number.isInteger(idx) && idx >= 0 && idx < selTl.keyframe_count);
    delBtn.disabled = !(currentSummary?.editable && !previewing && (hasSelectedMulti || hasSingle));
  }
}

async function saveMultipleBoneKeyframeProps(entries, { auto = false } = {}) {
  const animation = elements.workspaceAnimation?.value;
  if (!entries?.length || !animation || animation === "__new__" || !currentSummary?.editable) {
    return false;
  }
  if (poseMode !== "animate") {
    poseMode = "animate";
    $("#dockedTimelinePanel")?.classList.remove("collapsed");
    $("#bottomResizer")?.classList.remove("collapsed");
    updatePoseModeUi();
    resizeWorkspaceCanvas();
  }
  const { fps } = timelineMetrics(animation);
  const savedTime = timelineCurrentTime;
  const preservedNames = [...selectedBoneNames];
  const preservedPrimary = editorSelection?.type === "bone" ? editorSelection.key : preservedNames.at(-1) ?? null;
  const specs = [];
  let lastKeyTime = savedTime;

  for (const { boneState, props } of entries) {
    if (!boneState || !props?.length) continue;
    const setup = (currentSummary.setup_bones ?? currentSummary.bones).find(item => item.name === boneState.name) ?? boneState;
    for (const prop of props) {
      const hit = findBoneKeyframeAtTime(animation, boneState.name, prop, savedTime, fps);
      const keyTime = hit ? (Number(hit.frame.time) || 0) : (Math.round(savedTime * fps) / fps);
      let angle = null;
      let x = null;
      let y = null;
      if (prop === "rotate") {
        angle = boneState.rotation - setup.rotation;
      } else if (prop === "translate") {
        x = boneState.x - setup.x;
        y = boneState.y - setup.y;
      } else if (prop === "scale") {
        x = Math.abs(setup.scale_x) > 1e-6 ? boneState.scale_x / setup.scale_x : boneState.scale_x;
        y = Math.abs(setup.scale_y) > 1e-6 ? boneState.scale_y / setup.scale_y : boneState.scale_y;
      } else {
        continue;
      }
      specs.push({
        bone: boneState.name,
        property: prop,
        time: keyTime,
        angle,
        x,
        y,
      });
      lastKeyTime = keyTime;
    }
  }

  if (!specs.length) return false;
  const summary = await invoke("upsert_bone_keyframes", {
    input: requireInput(),
    atlas: selectedAtlas(),
    animation,
    items: specs,
  });

  for (const spec of specs) {
    dirtyBoneProps.get(spec.bone)?.delete(spec.property);
  }

  renderSummary(summary);
  poseMode = "animate";
  updatePoseModeUi();
  timelineCurrentTime = savedTime;
  if (preservedNames.length) {
    restoreBoneSelection(preservedNames, preservedPrimary);
  } else {
    restoreBoneSelection([specs[0].bone], specs[0].bone);
  }
  const hitRefs = [];
  for (const spec of specs) {
    const updatedHit = findBoneKeyframeAtTime(animation, spec.bone, spec.property, spec.time, fps);
    if (updatedHit) {
      hitRefs.push({
        timeline: updatedHit.timeline,
        frame: updatedHit.frame,
        index: updatedHit.index,
        time: spec.time,
      });
    }
  }
  if (hitRefs.length) {
    setSelectedKeyframes(hitRefs);
  }
  await seekTimeline(lastKeyTime);
  renderWorkspaceTimeline(animation);
  const frameNum = Math.round(lastKeyTime * fps);
  const distinctBones = [...new Set(specs.map(s => s.bone))];
  const distinctProps = [...new Set(specs.map(s => s.property))];
  setMessage(
    auto
      ? (distinctBones.length > 1
        ? `Auto Key: đã lưu ${distinctProps.join(", ")} cho ${distinctBones.length} bones tại frame ${frameNum}.`
        : `Auto Key: đã lưu keyframe ${distinctProps.join(", ")} cho "${distinctBones[0]}" tại frame ${frameNum}.`)
      : (distinctBones.length > 1
        ? `Đã lưu keyframe ${distinctProps.join(", ")} cho ${distinctBones.length} bones tại frame ${frameNum}.`
        : `Đã lưu keyframe ${distinctProps[0]} cho "${distinctBones[0]}" tại frame ${frameNum}.`),
  );
  return true;
}

async function saveBoneKeyframeProps(boneState, props, { auto = false } = {}) {
  return saveMultipleBoneKeyframeProps([{ boneState, props }], { auto });
}

async function saveBoneKeyframe(prop) {
  if (!elements.workspaceAnimation?.value || !currentSummary?.editable) return;
  const bones = selectedBoneObjects();
  const targetBones = bones.length ? bones : (editorSelection?.type === "bone" && currentBone() ? [currentBone()] : []);
  if (!targetBones.length) return;
  try {
    await saveMultipleBoneKeyframeProps(
      targetBones.map(bone => ({ boneState: bone, props: [prop] })),
      { auto: false },
    );
  } catch (error) {
    setMessage(String(error), true);
  }
}

async function deleteSelectedKeyframe() {
  if (!currentSummary?.editable) return;
  let targets = selectedKeyframes.filter(
    it => it.timeline && Number.isInteger(it.index) && it.index >= 0 && it.index < it.timeline.keyframe_count,
  );
  if (targets.length === 0) {
    const timeline = selectedTimeline();
    const frameIndex = Number($("#keyframeIndex").value);
    if (!timeline || !Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= timeline.keyframe_count) {
      return;
    }
    targets = [{ timeline, index: frameIndex, time: timelineCurrentTime }];
  }
  try {
    const savedTime = timelineCurrentTime;
    const savedAnim = targets[0].timeline.animation;
    const savedBoneNames = [...selectedBoneNames];
    const savedPrimary = editorSelection?.type === "bone" ? editorSelection.key : savedBoneNames.at(-1) ?? null;
    const summary = await invoke("delete_keyframes", {
      input: requireInput(),
      atlas: selectedAtlas(),
      animation: savedAnim,
      items: targets.map(it => ({ path: it.timeline.path, frame_index: it.index })),
    });
    selectedKeyframes = [];
    selectedKeyframeIds = new Set();
    renderSummary(summary);
    timelineCurrentTime = savedTime;
    if (savedBoneNames.length) {
      restoreBoneSelection(savedBoneNames, savedPrimary);
    }
    if (poseMode === "animate" && savedAnim && summary.animations.some(a => a.name === savedAnim)) {
      await seekTimeline(savedTime);
      renderWorkspaceTimeline(savedAnim);
    } else {
      await renderSetupPose(summary.source);
      updateTimelineReadout();
    }
    setMessage(targets.length === 1
      ? `Đã xóa keyframe (${targets[0].timeline.label}).`
      : `Đã xóa ${targets.length} keyframes.`);
  } catch (error) {
    setMessage(String(error), true);
  }
}

function setTimelineTime(time, _ignoredDuration = null) {
  timelineCurrentTime = Math.max(0, Number(time) || 0);
  updateTimelineReadout();
}

let pendingScrubTime = null;
let isSeeking = false;

function syncSummaryBones(bones) {
  if (!bones || !currentSummary?.bones) return;
  const boneMap = new Map(bones.map(b => [b.name, b]));
  for (let i = 0; i < currentSummary.bones.length; i++) {
    const existing = currentSummary.bones[i];
    const updated = boneMap.get(existing.name);
    if (updated) {
      currentSummary.bones[i] = {
        ...updated,
        color: updated.color ?? existing.color ?? null,
        ik: updated.ik ?? existing.ik ?? false,
      };
    }
  }
}

async function seekTimeline(time, _ignoredDuration = null) {
  if (poseMode !== "animate") {
    poseMode = "animate";
    $("#dockedTimelinePanel")?.classList.remove("collapsed");
    $("#bottomResizer")?.classList.remove("collapsed");
    updatePoseModeUi();
    resizeWorkspaceCanvas();
  }
  dirtyBoneProps.clear();
  setTimelineTime(time);
  const animation = elements.workspaceAnimation?.value;
  if (!animation || !currentSummary) return;

  pendingScrubTime = time;
  if (isSeeking) return;
  isSeeking = true;

  while (pendingScrubTime !== null) {
    const t = pendingScrubTime;
    pendingScrubTime = null;
    try {
      const scrubFrame = await invoke("seek_animation", {
        animation,
        time: t,
      });
      if (scrubFrame) {
        lastBatches = scrubFrame.batches;
        syncSummaryBones(scrubFrame.bones);
        drawFrame(lastBatches);
      }
    } catch (err) {
      console.warn("Lỗi tua animation timeline:", err);
    }
  }
  isSeeking = false;
  updateTransformControls();
  updateKeyButtonsState();
}

function selectTimeline(timeline, frameIndex, explicitTime = null) {
  if (previewing) stopPreview();
  lastInteractionScope = "timeline";
  const frame = timeline.frames[frameIndex];
  const seekTarget = typeof explicitTime === "number"
    ? explicitTime
    : (typeof frame?.time === "number" ? frame.time : 0);
  setSelectedKeyframes(
    frame ? [{ timeline, frame, index: frameIndex, time: seekTarget }] : [],
    { seek: false, syncInspector: true },
  );
  seekTimeline(seekTarget);
  renderWorkspaceTimeline(timeline.animation);
}

function scrubToTrackClientX(track, clientX) {
  const { fps } = timelineMetrics();
  const frame = timelineClientXToFrame(track, clientX);
  const layerEl = $(".layer-timeline");
  if (layerEl && timelineScrubbing) {
    const layerRect = layerEl.getBoundingClientRect();
    const sidebarW = $(".layer-name-heading")?.getBoundingClientRect().width || 205;
    if (clientX > layerRect.right - 20) {
      layerEl.scrollLeft += 24;
    } else if (clientX < layerRect.left + sidebarW + 16 && layerEl.scrollLeft > 0) {
      layerEl.scrollLeft = Math.max(0, layerEl.scrollLeft - 24);
    }
  }
  seekTimeline(frame / fps);
}

function scrubTimelineStart(event) {
  if (event.target.closest(".timeline-key")) return;
  if (previewing) stopPreview();
  lastInteractionScope = "timeline";
  timelineScrubbing = true;
  timelineScrubTrack = event.target.closest(".timeline-track") || event.currentTarget;
  timelineScrubTrack.setPointerCapture?.(event.pointerId);
  scrubTimelineMove(event);
}

function scrubTimelineMove(event) {
  if (!timelineScrubbing || !timelineScrubTrack) return;
  scrubToTrackClientX(timelineScrubTrack, event.clientX);
}

function timelineTrackPointerDown(event) {
  if (event.button !== 0) return;
  if (event.target.closest(".timeline-key")) return;
  if (previewing) stopPreview();
  lastInteractionScope = "timeline";
  const track = event.currentTarget;
  const container = $("#workspaceTimeline");
  const initialItems = (event.ctrlKey || event.metaKey) ? [...selectedKeyframes] : [];
  timelineMarqueeState = {
    track,
    container,
    startClientX: event.clientX,
    startClientY: event.clientY,
    additive: event.ctrlKey || event.metaKey,
    initialItems,
    active: false,
    boxEl: null,
  };
  track.setPointerCapture?.(event.pointerId);
}

function markTreeSelection() {
  document.querySelectorAll(".tree-item.selected").forEach(item => item.classList.remove("selected"));
  for (const item of document.querySelectorAll(".tree-item")) {
    if (item.dataset.kind === "bone") {
      if (selectedBoneNames.has(item.dataset.key)) {
        item.classList.add("selected");
      }
    } else if (editorSelection && item.dataset.kind === editorSelection.type && item.dataset.key === editorSelection.key) {
      item.classList.add("selected");
    } else if (
      editorSelection?.type === "mesh"
      && item.dataset.kind === "attachment"
      && item.dataset.key === `${editorSelection.slot}:${editorSelection.name}`
    ) {
      item.classList.add("selected");
    }
  }
}

function clearEditorSelection({ preserveTool = false } = {}) {
  selectedBoneNames.clear();
  lastSelectedTreeBoneName = null;
  selectedBoneName = "";
  selectedSlotName = "";
  selectedMeshId = "";
  selectedConstraintId = "";
  editorSelection = null;
  attEditMeshExpanded = false;
  draftAttachmentTransform = null;
  hoveredScaleHandle = null;
  if (!preserveTool && (activeTool === "mesh" || ["rotate", "move", "scale"].includes(activeTool))) {
    activeTool = "select";
  }
  const selEl = $("#workspaceSelection");
  if (selEl) selEl.textContent = "Chưa chọn đối tượng";
  markTreeSelection();
  updateEditorTools();
  renderWorkspaceTimeline(elements.workspaceAnimation?.value ?? "");
  drawFrame(lastBatches);
}

function updateBoneSelectionSummary() {
  const count = selectedBoneNames.size;
  draftAttachmentTransform = null;
  hoveredScaleHandle = null;
  if (count === 0) {
    selectedBoneName = "";
    editorSelection = null;
    $("#workspaceSelection").textContent = "Chưa chọn đối tượng";
  } else {
    const names = [...selectedBoneNames];
    const primaryName = editorSelection?.type === "bone" && selectedBoneNames.has(editorSelection.key)
      ? editorSelection.key
      : names[names.length - 1];
    selectedBoneName = primaryName;
    editorSelection = { type: "bone", key: primaryName };
    $("#workspaceSelection").textContent = count === 1
      ? `Bone · ${primaryName}`
      : `${count} bones đang chọn`;
  }
  if (activeTool === "mesh") {
    activeTool = "select";
  }
  markTreeSelection();
  updateEditorTools();
  updateKeyButtonsState();
  renderWorkspaceTimeline(elements.workspaceAnimation.value);
  drawFrame(lastBatches);
}

function selectBone(bone, options = {}) {
  const mode = options.mode ?? "replace";
  if (!bone) {
    if (mode === "replace") {
      clearEditorSelection();
    } else {
      updateBoneSelectionSummary();
    }
    return;
  }

  if (mode === "toggle") {
    if (selectedBoneNames.has(bone.name)) {
      selectedBoneNames.delete(bone.name);
      if (editorSelection?.key === bone.name) {
        const remaining = [...selectedBoneNames].at(-1);
        editorSelection = remaining ? { type: "bone", key: remaining } : null;
      }
    } else {
      selectedBoneNames.add(bone.name);
      editorSelection = { type: "bone", key: bone.name };
      lastSelectedTreeBoneName = bone.name;
    }
  } else if (mode === "range" && currentSummary?.bones) {
    const bonesList = currentSummary.bones;
    const anchorIndex = lastSelectedTreeBoneName
      ? Math.max(0, bonesList.findIndex(b => b.name === lastSelectedTreeBoneName))
      : 0;
    const targetIndex = Math.max(0, bonesList.findIndex(b => b.name === bone.name));
    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    for (let i = start; i <= end; i += 1) {
      selectedBoneNames.add(bonesList[i].name);
    }
    editorSelection = { type: "bone", key: bone.name };
  } else {
    selectedBoneNames = new Set([bone.name]);
    editorSelection = { type: "bone", key: bone.name };
    lastSelectedTreeBoneName = bone.name;
  }
  updateBoneSelectionSummary();
}

function selectMultipleBones(names, additive = false) {
  if (!additive) {
    selectedBoneNames = new Set(names);
  } else {
    for (const name of names) selectedBoneNames.add(name);
  }
  const primary = names.at(-1) ?? [...selectedBoneNames].at(-1) ?? null;
  editorSelection = primary ? { type: "bone", key: primary } : null;
  if (primary) lastSelectedTreeBoneName = primary;
  updateBoneSelectionSummary();
}

function selectConstraint(constraint) {
  selectedBoneNames.clear();
  lastSelectedTreeBoneName = null;
  if (activeTool === "mesh") activeTool = "select";
  selectedConstraintId = constraint ? constraint.id : "";
  editorSelection = constraint ? { type: "constraint", key: constraint.id } : null;
  if (constraint) {
    $("#workspaceSelection").textContent = `${constraint.kind} · ${constraint.name}`;
    updateConstraintEditor();
  }
  markTreeSelection();
  updateEditorTools();
  renderWorkspaceTimeline(elements.workspaceAnimation.value);
}

function selectSlot(slot) {
  selectedBoneNames.clear();
  lastSelectedTreeBoneName = null;
  lastInteractionScope = "tree";
  if (activeTool === "mesh") activeTool = "select";
  if (!slot) {
    selectedSlotName = "";
    editorSelection = null;
    $("#workspaceSelection").textContent = "Chưa chọn đối tượng";
  } else {
    selectedSlotName = slot.name;
    editorSelection = { type: "slot", key: slot.name };
    $("#workspaceSelection").textContent = `Slot · ${slot.name}`;
    updateSlotEditor();
  }
  markTreeSelection();
  updateEditorTools();
  renderWorkspaceTimeline(elements.workspaceAnimation.value);
  drawFrame(lastBatches);
}

function selectedAttachmentTarget() {
  if (editorSelection?.type !== "attachment") return null;
  const isMeshKind = editorSelection.kind === "mesh" || editorSelection.kind === "linkedmesh";
  const meshInfo = isMeshKind
    ? findMeshInfoForAttachment(editorSelection.slot, editorSelection.name, editorSelection.skin)
    : null;
  return {
    skin: editorSelection.skin || "default",
    slot: editorSelection.slot,
    name: editorSelection.name,
    kind: editorSelection.kind || "region",
    meshInfo,
  };
}

function selectMesh(mesh) {
  if (!mesh) {
    selectAttachment(null);
    return;
  }
  selectAttachment({
    slot: mesh.slot,
    name: mesh.name,
    kind: "mesh",
    skin: mesh.skin,
  });
}

function findMeshInfoForAttachment(slotName, attName, skinName = null) {
  const meshes = currentSummary?.meshes ?? [];
  return meshes.find(m => m.slot === slotName && m.name === attName && (!skinName || m.skin === skinName))
    ?? meshes.find(m => m.slot === slotName && m.name === attName)
    ?? null;
}

function selectAttachment(att) {
  selectedBoneNames.clear();
  selectedBoneName = "";
  lastSelectedTreeBoneName = null;
  lastInteractionScope = "tree";
  draftAttachmentTransform = null;
  hoveredScaleHandle = null;
  if (!att) {
    clearEditorSelection();
    return;
  }
  const nextKey = `${att.slot}:${att.name}`;
  if (editorSelection?.type !== "attachment" || editorSelection.key !== nextKey) {
    attEditMeshExpanded = false;
  }
  const isMeshKind = att.kind === "mesh" || att.kind === "linkedmesh";
  editorSelection = {
    type: "attachment",
    key: nextKey,
    slot: att.slot,
    name: att.name,
    kind: att.kind || "region",
    skin: att.skin || "default",
  };
  const labelKind = isMeshKind ? "Mesh" : "Attachment";
  $("#workspaceSelection").textContent = `${labelKind} · ${att.slot} / ${att.name}`;
  if (currentSummary?.slots.some(s => s.name === att.slot)) {
    selectedSlotName = att.slot;
  }
  const meshInfo = isMeshKind ? findMeshInfoForAttachment(att.slot, att.name, att.skin) : null;
  selectedMeshId = meshInfo ? meshInfo.id : "";
  if (!meshInfo?.editable && activeTool === "mesh") {
    activeTool = "select";
  }
  markTreeSelection();
  updateEditorTools();
  renderWorkspaceTimeline(elements.workspaceAnimation.value);
  drawFrame(lastBatches);
}

function selectedMeshOverlayInfo() {
  const target = selectedAttachmentTarget();
  if (!target) return null;
  if (target.kind === "mesh" || target.kind === "linkedmesh") {
    return { slot: target.slot, name: target.name, meshInfo: target.meshInfo };
  }
  return null;
}

function createTreeIconSvg(kind, color = "#9b9b9b") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("tree-icon-svg");

  if (kind === "bone") {
    const body = document.createElementNS(ns, "path");
    body.setAttribute("d", "M2.3 13.7 12.6 2.2l1.2 1.2-9 10.3z");
    body.setAttribute("fill", color);
    body.setAttribute("stroke", "#181a21");
    body.setAttribute("stroke-width", "1.1");
    const joint = document.createElementNS(ns, "circle");
    joint.setAttribute("cx", "3.4");
    joint.setAttribute("cy", "12.6");
    joint.setAttribute("r", "2.1");
    joint.setAttribute("fill", "#272a33");
    joint.setAttribute("stroke", color);
    joint.setAttribute("stroke-width", "1.3");
    svg.append(body, joint);
    return svg;
  }
  if (kind === "slot") {
    const outer = document.createElementNS(ns, "circle");
    outer.setAttribute("cx", "8");
    outer.setAttribute("cy", "8");
    outer.setAttribute("r", "5.3");
    outer.setAttribute("fill", "#5a5e6b");
    outer.setAttribute("stroke", "#d5dae6");
    outer.setAttribute("stroke-width", "1.4");
    const inner = document.createElementNS(ns, "circle");
    inner.setAttribute("cx", "8");
    inner.setAttribute("cy", "8");
    inner.setAttribute("r", "2.1");
    inner.setAttribute("fill", "#f0f2f8");
    svg.append(outer, inner);
    return svg;
  }
  if (kind === "mesh" || kind === "linkedmesh") {
    const edge = document.createElementNS(ns, "path");
    edge.setAttribute("d", "M3 3h10v10H3z");
    edge.setAttribute("fill", "rgba(38, 178, 198, 0.14)");
    edge.setAttribute("stroke", "#39d9ea");
    edge.setAttribute("stroke-width", "1.2");
    const tri = document.createElementNS(ns, "path");
    tri.setAttribute("d", "M3 3 13 13M8 3 3 13M8 3 13 8M3 8 13 8");
    tri.setAttribute("stroke", "#e38b3b");
    tri.setAttribute("stroke-width", "1.1");
    svg.append(edge, tri);
    for (const [cx, cy] of [[3, 3], [8, 3], [13, 3], [3, 8], [13, 8], [3, 13], [13, 13]]) {
      const pt = document.createElementNS(ns, "rect");
      pt.setAttribute("x", String(cx - 1.1));
      pt.setAttribute("y", String(cy - 1.1));
      pt.setAttribute("width", "2.2");
      pt.setAttribute("height", "2.2");
      pt.setAttribute("fill", "#47ecff");
      svg.append(pt);
    }
    return svg;
  }
  if (kind === "paperclip") {
    const clip = document.createElementNS(ns, "path");
    clip.setAttribute("d", "M11.6 5.2 6.4 10.4a1.6 1.6 0 0 1-2.3-2.3l5.6-5.6a2.6 2.6 0 0 1 3.7 3.7L7.3 12.3a3.6 3.6 0 0 1-5.1-5.1L7.3 2");
    clip.setAttribute("fill", "none");
    clip.setAttribute("stroke", "currentColor");
    clip.setAttribute("stroke-width", "1.35");
    clip.setAttribute("stroke-linecap", "round");
    svg.append(clip);
    return svg;
  }
  if (kind === "constraint") {
    const link = document.createElementNS(ns, "path");
    link.setAttribute("d", "M3 8h10M8 3l5 5-5 5");
    link.setAttribute("fill", "none");
    link.setAttribute("stroke", "#ffcf5b");
    link.setAttribute("stroke-width", "1.5");
    link.setAttribute("stroke-linecap", "round");
    svg.append(link);
    return svg;
  }
  // Default region / image attachment icon
  const frame = document.createElementNS(ns, "rect");
  frame.setAttribute("x", "2.2");
  frame.setAttribute("y", "2.6");
  frame.setAttribute("width", "11.6");
  frame.setAttribute("height", "10.8");
  frame.setAttribute("rx", "1.4");
  frame.setAttribute("fill", "#357f8e");
  frame.setAttribute("stroke", "#9fe3f0");
  frame.setAttribute("stroke-width", "1.1");
  const hill = document.createElementNS(ns, "path");
  hill.setAttribute("d", "M3 12.2 6.2 8.2l2.3 2.5 1.8-1.9 2.7 3.4z");
  hill.setAttribute("fill", "#8ce4c9");
  const sun = document.createElementNS(ns, "circle");
  sun.setAttribute("cx", "10.8");
  sun.setAttribute("cy", "5.5");
  sun.setAttribute("r", "1.2");
  sun.setAttribute("fill", "#fff4c2");
  svg.append(frame, hill, sun);
  return svg;
}

function collectSlotAttachments(summary, slot) {
  const allEntries = summary.skin_attachments ?? [];
  const activeSet = new Set(["default", ...activeSkinNames]);
  const slotEntries = allEntries.filter(e => e.slot_name === slot.name);
  const picked = [];
  const seenNames = new Set();

  const pushUnique = entry => {
    if (seenNames.has(entry.attachment_name)) return;
    seenNames.add(entry.attachment_name);
    picked.push({
      slot: slot.name,
      name: entry.attachment_name,
      kind: entry.attachment_type || "region",
      skin: entry.skin_name,
    });
  };

  for (const e of slotEntries) {
    if (e.skin_name === "default") pushUnique(e);
  }
  for (const e of slotEntries) {
    if (activeSet.has(e.skin_name)) pushUnique(e);
  }
  if (slot.attachment_name) {
    const activeMatch = slotEntries.find(e => e.attachment_name === slot.attachment_name);
    if (activeMatch) {
      pushUnique(activeMatch);
    } else if (!seenNames.has(slot.attachment_name)) {
      const isMesh = Boolean(findMeshInfoForAttachment(slot.name, slot.attachment_name));
      seenNames.add(slot.attachment_name);
      picked.push({
        slot: slot.name,
        name: slot.attachment_name,
        kind: isMesh ? "mesh" : "region",
        skin: "default",
      });
    }
  }
  if (picked.length === 0) {
    for (const e of slotEntries) pushUnique(e);
  }
  return picked;
}

function renderWorkspaceTree(summary) {
  const tree = $("#workspaceTree");
  tree.replaceChildren();
  tree.classList.toggle(
    "empty-state",
    !summary.bones.length && !summary.slots.length && !summary.constraints.length && !summary.meshes.length,
  );
  tree.onclick = event => {
    lastInteractionScope = "tree";
    if (!event.target.closest(".tree-item") && !event.target.closest(".tree-toggle")) {
      selectBone(null);
    }
  };

  const childBonesMap = new Map();
  const rootBones = [];
  for (let i = 0; i < summary.bones.length; i++) {
    const b = summary.bones[i];
    if (b.parent_index !== null && b.parent_index !== undefined && summary.bones[b.parent_index]) {
      const pName = summary.bones[b.parent_index].name;
      if (!childBonesMap.has(pName)) childBonesMap.set(pName, []);
      childBonesMap.get(pName).push(b);
    } else {
      rootBones.push(b);
    }
  }

  const slotsByBone = new Map();
  const orphanSlots = [];
  const boneNames = new Set(summary.bones.map(b => b.name));
  for (const slot of summary.slots) {
    if (boneNames.has(slot.bone_name)) {
      if (!slotsByBone.has(slot.bone_name)) slotsByBone.set(slot.bone_name, []);
      slotsByBone.get(slot.bone_name).push(slot);
    } else {
      orphanSlots.push(slot);
    }
  }

  const makeBranch = (nodeId, kind, key, iconEl, labelText, hasChildren, onClick, { dimmed = false, activeBadge = null } = {}) => {
    const wrap = document.createElement("div");
    wrap.className = "tree-node";
    const row = document.createElement("div");
    row.className = "tree-row-line";

    const isCollapsed = collapsedTreeNodes.has(nodeId);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = `tree-toggle${hasChildren ? "" : " leaf"}`;
    toggle.textContent = isCollapsed ? "▸" : "▾";
    toggle.tabIndex = hasChildren ? 0 : -1;
    toggle.addEventListener("click", event => {
      event.stopPropagation();
      if (collapsedTreeNodes.has(nodeId)) collapsedTreeNodes.delete(nodeId);
      else collapsedTreeNodes.add(nodeId);
      renderWorkspaceTree(currentSummary);
    });

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `tree-item${dimmed ? " dimmed" : ""}`;
    btn.dataset.kind = kind;
    btn.dataset.key = key;
    if (iconEl) btn.append(iconEl);
    const textSpan = document.createElement("span");
    textSpan.textContent = labelText;
    btn.append(textSpan);
    if (activeBadge !== null) {
      const badge = document.createElement("span");
      badge.className = `tree-active-badge${activeBadge ? " active" : ""}`;
      badge.title = activeBadge ? "Đang hiển thị trên slot" : "Chưa gắn vào slot";
      badge.append(createTreeIconSvg("paperclip"));
      btn.append(badge);
    }
    btn.addEventListener("click", event => {
      event.stopPropagation();
      lastInteractionScope = "tree";
      onClick(event);
    });

    row.append(toggle, btn);
    wrap.append(row);

    let childHost = null;
    if (hasChildren && !isCollapsed) {
      childHost = document.createElement("div");
      childHost.className = "tree-children";
      wrap.append(childHost);
    }
    return { wrap, childHost };
  };

  const renderSlotBranch = (slot, container) => {
    const atts = collectSlotAttachments(summary, slot);
    const slotNode = makeBranch(
      `slot:${slot.name}`,
      "slot",
      slot.name,
      createTreeIconSvg("slot"),
      slot.name,
      atts.length > 0,
      () => selectSlot(slot),
    );
    container.append(slotNode.wrap);
    if (slotNode.childHost) {
      for (const att of atts) {
        const isActive = slot.attachment_name === att.name;
        const attNode = makeBranch(
          `att:${att.slot}:${att.name}`,
          "attachment",
          `${att.slot}:${att.name}`,
          createTreeIconSvg(att.kind),
          att.name,
          false,
          () => selectAttachment(att),
          { dimmed: !isActive, activeBadge: isActive },
        );
        slotNode.childHost.append(attNode.wrap);
      }
    }
  };

  const renderBoneBranch = (bone, container) => {
    const childBones = childBonesMap.get(bone.name) ?? [];
    const childSlots = slotsByBone.get(bone.name) ?? [];
    const boneColor = parseBoneColor(bone.color, 1.0) || "#9b9b9b";
    const boneNode = makeBranch(
      `bone:${bone.name}`,
      "bone",
      bone.name,
      createTreeIconSvg("bone", boneColor),
      bone.name,
      childBones.length > 0 || childSlots.length > 0,
      event => {
        const mode = event.shiftKey ? "range" : (event.ctrlKey || event.metaKey) ? "toggle" : "replace";
        selectBone(bone, { mode });
      },
    );
    container.append(boneNode.wrap);
    if (boneNode.childHost) {
      for (const slot of childSlots) renderSlotBranch(slot, boneNode.childHost);
      for (const childBone of childBones) renderBoneBranch(childBone, boneNode.childHost);
    }
  };

  for (const rb of rootBones) renderBoneBranch(rb, tree);
  for (const orphan of orphanSlots) renderSlotBranch(orphan, tree);

  if (summary.constraints.length) {
    const cGroup = makeBranch(
      "group:constraints",
      "group",
      "constraints",
      createTreeIconSvg("constraint"),
      `Constraints (${summary.constraints.length})`,
      true,
      () => {
        if (collapsedTreeNodes.has("group:constraints")) collapsedTreeNodes.delete("group:constraints");
        else collapsedTreeNodes.add("group:constraints");
        renderWorkspaceTree(currentSummary);
      },
    );
    tree.append(cGroup.wrap);
    if (cGroup.childHost) {
      for (const c of summary.constraints) {
        const node = makeBranch(
          `constraint:${c.id}`,
          "constraint",
          c.id,
          createTreeIconSvg("constraint"),
          `${c.kind} · ${c.name}`,
          false,
          () => selectConstraint(c),
        );
        cGroup.childHost.append(node.wrap);
      }
    }
  }
  markTreeSelection();
}

function currentBone() {
  const key = editorSelection?.type === "bone" ? editorSelection.key : selectedBoneName;
  return currentSummary?.bones.find(bone => bone.name === key) ?? null;
}

function selectedValidAttachmentTarget() {
  const selAtt = selectedAttachmentTarget();
  if (!selAtt || !currentSummary) return null;
  const exists = (currentSummary.attachment_details ?? []).some(
    a => a.slot === selAtt.slot && a.name === selAtt.name,
  ) || (currentSummary.skin_attachments ?? []).some(
    a => a.slot_name === selAtt.slot && a.attachment_name === selAtt.name,
  ) || (currentSummary.slots ?? []).some(
    s => s.name === selAtt.slot && s.attachment_name === selAtt.name,
  );
  return exists ? selAtt : null;
}

function isAttachmentTransformEditable(att) {
  if (!att) return false;
  return att.kind === "region"
    || att.kind === "boundingbox"
    || (att.kind === "mesh" && Boolean(att.meshInfo?.editable));
}

function getAttachmentLocalTransformValues(att) {
  if (!att) return null;
  const detail = findAttachmentDetail(att.skin, att.slot, att.name);
  if (att.kind === "region") {
    return {
      x: detail?.x ?? 0,
      y: detail?.y ?? 0,
      rotation: detail?.rotation ?? 0,
      scale_x: detail?.scale_x ?? 1,
      scale_y: detail?.scale_y ?? 1,
    };
  }
  const verts = att.meshInfo?.vertices;
  if (verts?.length) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [vx, vy] of verts) {
      minX = Math.min(minX, vx);
      maxX = Math.max(maxX, vx);
      minY = Math.min(minY, vy);
      maxY = Math.max(maxY, vy);
    }
    return {
      x: (minX + maxX) * 0.5,
      y: (minY + maxY) * 0.5,
      rotation: 0,
      scale_x: 1,
      scale_y: 1,
    };
  }
  return { x: 0, y: 0, rotation: 0, scale_x: 1, scale_y: 1 };
}

function updateEditorTools() {
  const canEdit = Boolean(currentSummary?.editable && !previewing);
  const selectedBone = editorSelection?.type === "bone" ? currentBone() : null;
  const selAtt = selectedValidAttachmentTarget();
  const hasTransformTarget = Boolean(selectedBone || selAtt);
  const canUseTransformTools = Boolean(canEdit && hasTransformTarget);
  const canEditTransformFields = Boolean(canEdit && (selectedBone || isAttachmentTransformEditable(selAtt)));
  const canEditMeshVerts = Boolean(canEdit && selAtt?.kind === "mesh" && selAtt.meshInfo?.editable);
  const canAutoMesh = Boolean(canEdit && selAtt && (selAtt.kind === "region" || selAtt.kind === "mesh") && selAtt.meshInfo?.editable !== false);
  const canRemoveMesh = Boolean(canEdit && selAtt && (selAtt.kind === "mesh" || selAtt.kind === "linkedmesh"));
  if (activeTool === "mesh" && !canEditMeshVerts) {
    activeTool = "select";
  }
  if (activeTool === "create-bone" && poseMode !== "setup") {
    activeTool = "select";
  }
  if (["rotate", "move", "scale"].includes(activeTool) && !canUseTransformTools) {
    activeTool = "select";
    hoveredScaleHandle = null;
  }
  if (activeTool !== "scale") {
    hoveredScaleHandle = null;
  }
  for (const button of document.querySelectorAll("button[data-tool]")) {
    if (button.dataset.tool === "mesh") {
      button.disabled = !canEditMeshVerts;
    } else if (button.dataset.tool === "create-bone") {
      button.disabled = !canEdit || poseMode !== "setup";
    } else {
      button.disabled = !currentSummary || (button.dataset.tool !== "select" && !canEdit);
    }
  }
  const autoMeshBtn = $("#autoMeshBtn");
  const deleteMeshBtn = $("#deleteMeshBtn");
  if (autoMeshBtn) autoMeshBtn.disabled = !canAutoMesh;
  if (deleteMeshBtn) deleteMeshBtn.disabled = !canRemoveMesh;
  for (const button of document.querySelectorAll("[data-transform-tool]")) {
    button.disabled = !canUseTransformTools;
  }
  for (const input of document.querySelectorAll("[data-transform-field]")) {
    input.disabled = !canEditTransformFields;
  }
  const transformTitle = $("#transformTitle");
  if (transformTitle) {
    transformTitle.textContent = "Transform";
    transformTitle.title = selectedBone
      ? (selectedBoneNames.size > 1 ? `Transform · ${selectedBone.name} (+${selectedBoneNames.size - 1})` : `Transform · ${selectedBone.name}`)
      : (selAtt ? `Transform · ${selAtt.name}` : "Transform");
  }
  document.querySelectorAll(".transform-row").forEach(row =>
    row.classList.toggle("active", row.dataset.toolRow === activeTool));
  elements.workspaceCanvas.dataset.tool = activeTool;
  for (const button of document.querySelectorAll("button[data-tool]")) {
    const active = button.dataset.tool === activeTool;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  updateMeshEditor();
  updateInspectorPanel();
  updateTransformControls(selectedBone, selAtt);
  updateKeyButtonsState(selectedBone);
  updatePoseModeUi();
}

function setActiveTool(tool) {
  if (tool === "create-bone" && poseMode !== "setup") {
    setMessage("Chỉ tạo được bone trong chế độ Setup.", true);
    return;
  }
  if (["rotate", "move", "scale"].includes(tool) && !currentBone() && !selectedValidAttachmentTarget()) {
    setMessage("Chọn bone hoặc attachment trước khi dùng Transform.", true);
    return;
  }
  if (tool === "mesh") {
    const selAtt = selectedAttachmentTarget();
    if (!selAtt || selAtt.kind !== "mesh" || !selAtt.meshInfo?.editable) {
      setMessage(
        selAtt
          ? "Attachment đang chọn chưa là unweighted mesh; hãy dùng Auto Mesh trước."
          : "Chỉ áp dụng công cụ Mesh cho attachment đang chọn.",
        true,
      );
      return;
    }
  }
  activeTool = tool;
  hoveredScaleHandle = null;
  updateEditorTools();
  drawFrame(lastBatches);
}

async function runAutoMeshForSelection() {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) {
    setMessage("Hãy chọn một attachment (vùng ảnh/mesh) trước khi Auto Mesh.", true);
    return;
  }
  if (att.kind !== "region" && att.kind !== "mesh") {
    setMessage(`Không hỗ trợ Auto Mesh cho attachment loại "${att.kind}".`, true);
    return;
  }
  const readNum = (sel, fallback, min, max) => {
    const n = Math.round(Number($(sel)?.value));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  try {
    setMessage(`Đang tạo Auto Mesh cho "${att.slot} / ${att.name}"...`);
    const summary = await invoke("auto_mesh_attachment", {
      input: requireInput(),
      atlas: selectedAtlas(),
      skin: att.skin,
      slot: att.slot,
      attachment: att.name,
      detail: readNum("#meshParamDetail", 100, 1, 100),
      concavity: readNum("#meshParamConcavity", 20, 0, 100),
      refinement: readNum("#meshParamRefinement", 50, 0, 100),
      alphaThresh: readNum("#meshParamAlpha", 8, 0, 255),
      padding: readNum("#meshParamPadding", 1, 0, 16),
      includeOptionalFields: Boolean($("#meshParamOptional")?.checked),
    });
    attEditMeshExpanded = true;
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectAttachment({ slot: att.slot, name: att.name, kind: "mesh", skin: att.skin });
    const meshInfo = findMeshInfoForAttachment(att.slot, att.name, att.skin);
    if (meshInfo?.editable) {
      setActiveTool("mesh");
    }
    setMessage(`Đã tạo Auto Mesh cho attachment "${att.name}" (${meshInfo?.vertex_count ?? 0} đỉnh).`);
  } catch (error) {
    setMessage(String(error), true);
  }
}

async function removeMeshFromSelection() {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) {
    setMessage("Chỉ áp dụng Xóa Mesh cho attachment đang chọn.", true);
    return;
  }
  if (att.kind !== "mesh" && att.kind !== "linkedmesh") {
    setMessage("Attachment đang chọn không phải là mesh.", true);
    return;
  }
  try {
    const summary = await invoke("remove_attachment_mesh", {
      input: requireInput(),
      atlas: selectedAtlas(),
      skin: att.skin,
      slot: att.slot,
      attachment: att.name,
    });
    if (activeTool === "mesh") activeTool = "select";
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectAttachment({ slot: att.slot, name: att.name, kind: "region", skin: att.skin });
    setMessage(`Đã xóa mesh của "${att.name}" và chuyển về region.`);
  } catch (error) {
    setMessage(String(error), true);
  }
}

function updateTransformControls(
  bone = editorSelection?.type === "bone" ? currentBone() : null,
  selAtt = selectedValidAttachmentTarget(),
) {
  let sourceValues = null;
  if (bone) {
    sourceValues = bone;
  } else if (selAtt) {
    if (
      draftAttachmentTransform
      && draftAttachmentTransform.slot === selAtt.slot
      && draftAttachmentTransform.name === selAtt.name
      && draftAttachmentTransform.previewValues
    ) {
      sourceValues = draftAttachmentTransform.previewValues;
    } else {
      sourceValues = getAttachmentLocalTransformValues(selAtt);
    }
  }
  const values = sourceValues
    ? {
        rotation: sourceValues.rotation,
        x: sourceValues.x,
        y: sourceValues.y,
        scale_x: sourceValues.scale_x,
        scale_y: sourceValues.scale_y,
      }
    : null;
  for (const input of document.querySelectorAll("[data-transform-field]")) {
    if (document.activeElement === input) continue;
    const value = values ? values[input.dataset.transformField] : undefined;
    input.value = value !== undefined && Number.isFinite(Number(value))
      ? Number(value).toFixed(3)
      : "";
  }
}

async function applyTransformFields() {
  const bone = editorSelection?.type === "bone" ? currentBone() : null;
  const att = !bone ? selectedValidAttachmentTarget() : null;
  if (!currentSummary?.editable) return;
  const values = Object.fromEntries([...document.querySelectorAll("[data-transform-field]")]
    .map(input => [input.dataset.transformField, Number(input.value)]));
  if (!Object.values(values).every(Number.isFinite)) {
    setMessage("Các giá trị Transform phải là số hữu hạn.", true);
    updateTransformControls(bone, att);
    return;
  }

  if (!bone && att) {
    if (!isAttachmentTransformEditable(att)) {
      setMessage(`Attachment loại "${att.kind}" không hỗ trợ sửa Transform.`, true);
      updateTransformControls(null, att);
      return;
    }
    const base = getAttachmentLocalTransformValues(att);
    const dx = values.x - base.x;
    const dy = values.y - base.y;
    const dRot = values.rotation - base.rotation;
    const scaleFx = Math.abs(base.scale_x) > 1e-6 ? values.scale_x / base.scale_x : values.scale_x;
    const scaleFy = Math.abs(base.scale_y) > 1e-6 ? values.scale_y / base.scale_y : values.scale_y;
    try {
      const summary = await invoke("apply_attachment_transform", {
        input: requireInput(),
        atlas: selectedAtlas(),
        skin: att.skin,
        slot: att.slot,
        attachment: att.name,
        dx,
        dy,
        dRot,
        scaleFx,
        scaleFy,
        pivotX: base.x,
        pivotY: base.y,
      });
      renderSummary(summary);
      await refreshWorkspacePose(summary.source);
      selectAttachment(att);
      setMessage(`Đã cập nhật Transform của attachment "${att.name}".`);
    } catch (error) {
      setMessage(String(error), true);
      updateTransformControls(null, att);
    }
    return;
  }

  const selectedList = selectedBoneObjects();
  const targetBones = selectedList.length ? selectedList : (bone ? [bone] : []);
  if (!bone || !targetBones.length) return;

  const rotChanged = Math.abs(values.rotation - bone.rotation) > 1e-4;
  const xChanged = Math.abs(values.x - bone.x) > 1e-4;
  const yChanged = Math.abs(values.y - bone.y) > 1e-4;
  const sxChanged = Math.abs(values.scale_x - bone.scale_x) > 1e-4;
  const syChanged = Math.abs(values.scale_y - bone.scale_y) > 1e-4;
  const dRot = values.rotation - bone.rotation;
  const dx = values.x - bone.x;
  const dy = values.y - bone.y;
  const hasBaseSx = Math.abs(bone.scale_x) > 1e-6;
  const hasBaseSy = Math.abs(bone.scale_y) > 1e-6;
  const sxRatio = hasBaseSx ? values.scale_x / bone.scale_x : 1;
  const syRatio = hasBaseSy ? values.scale_y / bone.scale_y : 1;
  const sxDelta = values.scale_x - bone.scale_x;
  const syDelta = values.scale_y - bone.scale_y;

  const transforms = targetBones.map(item => (item.name === bone.name
    ? {
        bone: item.name,
        x: values.x,
        y: values.y,
        rotation: values.rotation,
        scale_x: values.scale_x,
        scale_y: values.scale_y,
      }
    : {
        bone: item.name,
        x: xChanged ? item.x + dx : item.x,
        y: yChanged ? item.y + dy : item.y,
        rotation: rotChanged ? item.rotation + dRot : item.rotation,
        scale_x: sxChanged ? (hasBaseSx ? item.scale_x * sxRatio : item.scale_x + sxDelta) : item.scale_x,
        scale_y: syChanged ? (hasBaseSy ? item.scale_y * syRatio : item.scale_y + syDelta) : item.scale_y,
      }));

  if (poseMode === "animate") {
    const changedProps = [];
    if (rotChanged) changedProps.push("rotate");
    if (xChanged || yChanged) changedProps.push("translate");
    if (sxChanged || syChanged) changedProps.push("scale");
    try {
      const rawAnim = elements.workspaceAnimation?.value || null;
      const anim = rawAnim && rawAnim !== "__new__" ? rawAnim : null;
      const frame = await invoke("preview_pose_bone_transforms", {
        input: requireInput(),
        atlas: selectedAtlas(),
        animation: anim,
        time: anim ? timelineCurrentTime : null,
        transforms,
      });
      if (frame?.bones) syncSummaryBones(frame.bones);
      lastBatches = frame.batches;
      drawFrame(lastBatches);
      if (autoKeyEnabled && anim && changedProps.length > 0) {
        await saveMultipleBoneKeyframeProps(
          transforms.map(t => ({
            boneState: {
              name: t.bone,
              x: t.x,
              y: t.y,
              rotation: t.rotation,
              scale_x: t.scale_x,
              scale_y: t.scale_y,
            },
            props: changedProps,
          })),
          { auto: true },
        );
        return;
      }
      for (const t of transforms) {
        for (const prop of changedProps) markDirtyBoneProp(t.bone, prop);
      }
      updateTransformControls(currentBone());
      updateKeyButtonsState(currentBone());
      setMessage(
        transforms.length > 1
          ? `Đã chỉnh pose ${transforms.length} bones (nhấn biểu tượng chìa khóa để lưu keyframe).`
          : `Đã chỉnh pose "${bone.name}" (nhấn biểu tượng chìa khóa để lưu keyframe).`,
      );
    } catch (error) {
      setMessage(String(error), true);
      updateTransformControls(bone);
    }
    return;
  }
  const preservedNames = targetBones.map(b => b.name);
  try {
    const summary = await invoke("apply_bone_transforms", {
      input: requireInput(),
      atlas: selectedAtlas(),
      transforms,
    });
    renderSummary(summary);
    await renderSetupPose(summary.source);
    restoreBoneSelection(preservedNames, bone.name);
    setMessage(
      transforms.length > 1
        ? `Đã cập nhật Transform cho ${transforms.length} bones.`
        : `Đã cập nhật Transform của "${bone.name}".`,
    );
  } catch (error) {
    setMessage(String(error), true);
    updateTransformControls(bone);
  }
}

function hexToRgb(hex) {
  return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
}

function updateSlotEditor() {
  const slotKey = editorSelection?.type === "slot" ? editorSelection.key : selectedSlotName;
  const slot = currentSummary?.slots.find(item => item.name === slotKey) ?? null;
  $("#applySlotEdit").disabled = !currentSummary?.editable || !slot;
  if (!slot) return;
  const color = slot.color;
  const red = Math.round(color.r * 255).toString(16).padStart(2, "0");
  const green = Math.round(color.g * 255).toString(16).padStart(2, "0");
  const blue = Math.round(color.b * 255).toString(16).padStart(2, "0");
  $("#slotColor").value = `#${red}${green}${blue}`;
  $("#slotAlpha").value = color.a;
  $("#slotAttachment").value = slot.attachment_name ?? "";
}

function renderSummary(summary) {
  stopPreview();
  const validBones = new Set(summary.bones.map(b => b.name));
  for (const name of [...selectedBoneNames]) {
    if (!validBones.has(name)) selectedBoneNames.delete(name);
  }
  if (editorSelection?.type === "bone" && !validBones.has(editorSelection.key)) {
    const fallback = [...selectedBoneNames].at(-1);
    editorSelection = fallback ? { type: "bone", key: fallback } : null;
  } else if (editorSelection?.type === "constraint" && !summary.constraints.some(c => c.id === editorSelection.key)) {
    editorSelection = null;
  } else if (editorSelection?.type === "attachment") {
    const attMatch = (summary.attachment_details ?? []).find(
      item => item.skin === editorSelection.skin && item.slot === editorSelection.slot && item.name === editorSelection.name,
    );
    if (!attMatch) {
      editorSelection = null;
    } else {
      editorSelection = { ...editorSelection, kind: attMatch.kind };
    }
  }
  const prevBone = editorSelection?.type === "bone" ? editorSelection.key : selectedBoneName;
  const prevSlot = editorSelection?.type === "slot" ? editorSelection.key : selectedSlotName;
  const selectedAnimation = elements.workspaceAnimation.value;
  const prevConstraint = editorSelection?.type === "constraint" ? editorSelection.key : selectedConstraintId;
  const prevMesh = selectedMeshId;
  currentSummary = summary;
  if (!exportVersionManual && summary.export_version) {
    exportVersion = summary.export_version;
  }
  const source = summary.source.split(/[\\/]/).pop() || summary.source;
  const versionLabel = summary.spine_version ? `Spine ${summary.spine_version} · ` : "";
  $("#workspaceTitle").textContent = source;
  $("#workspaceStatus").textContent = summary.editable
    ? `${versionLabel}Chọn bone để lọc keyframe; giữ Ctrl/Shift hoặc kéo khung để chọn nhiều bone. Phải chuột để di chuyển, cuộn để zoom. ${summary.bone_count} bones · ${summary.slot_count} slots · ${summary.textures.length} PNG.`
    : `${versionLabel}Đã dựng từ .skel ở chế độ xem.`;
  renderSkinBrowser(summary);
  selectedBoneName = syncSelectedKey(summary.bones, bone => bone.name, prevBone);
  selectedSlotName = syncSelectedKey(summary.slots, slot => slot.name, prevSlot);

  const animSelect = elements.workspaceAnimation;
  animSelect.replaceChildren();
  if (summary.animations.length === 0 && summary.editable) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "(Chưa có animation)";
    animSelect.append(placeholder);
  }
  for (const animation of summary.animations) {
    const option = document.createElement("option");
    option.value = animation.name;
    option.textContent = `${animation.name} (${animation.duration.toFixed(2)}s)`;
    animSelect.append(option);
  }
  if (summary.editable) {
    const newOpt = document.createElement("option");
    newOpt.value = "__new__";
    newOpt.textContent = "+ New animation...";
    animSelect.append(newOpt);
  }
  const validPrev = selectedAnimation && selectedAnimation !== "__new__"
    && summary.animations.some(a => a.name === selectedAnimation);
  const nextAnim = validPrev ? selectedAnimation : (summary.animations[0]?.name ?? "");
  animSelect.value = nextAnim;
  lastSelectedAnimation = nextAnim;
  animSelect.disabled = !summary.editable && summary.animations.length === 0;
  elements.previewToggle.disabled = summary.animations.length === 0;
  if (typeof syncAnimationRecycledPicker === "function") {
    syncAnimationRecycledPicker(summary, nextAnim);
  }

  selectedConstraintId = syncSelectedKey(summary.constraints, item => item.id, prevConstraint);
  selectedMeshId = syncSelectedKey(summary.meshes, item => item.id, prevMesh);
  updateSlotEditor();
  updateConstraintEditor();
  updateMeshEditor();
  refreshAnimationTimelines(false);
  renderWorkspaceTree(summary);
  $("#undoBtn").disabled = !summary.can_undo;
  $("#redoBtn").disabled = !summary.can_redo;
  $("#topSkinsBadge").textContent = summary.skins?.length ?? 0;
  $("#dockSkinsBadge").textContent = summary.skins?.length ?? 0;
  updateEditorTools();
}

function drawEmptyPreview(message = "Chọn animation rồi nhấn Phát", canvas = elements.previewCanvas) {
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#818597";
  context.font = "14px Segoe UI";
  context.textAlign = "center";
  context.fillText(message, canvas.width / 2, canvas.height / 2);
}

const textureObjectIds = new WeakMap();
const baseImageDataCache = new WeakMap();
const tintedTextureCache = new Map();
let nextTextureObjectId = 1;

function getTextureObjectId(image) {
  let id = textureObjectIds.get(image);
  if (!id) {
    id = nextTextureObjectId++;
    textureObjectIds.set(image, id);
  }
  return id;
}

function getTintedTexture(image, r, g, b) {
  if (r === 255 && g === 255 && b === 255) return image;
  const key = `${getTextureObjectId(image)}:${r},${g},${b}`;
  const cached = tintedTextureCache.get(key);
  if (cached) return cached;

  const w = image.naturalWidth;
  const h = image.naturalHeight;
  if (!w || !h) return image;

  let base = baseImageDataCache.get(image);
  if (!base) {
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = w;
    srcCanvas.height = h;
    const srcCtx = srcCanvas.getContext("2d");
    srcCtx.drawImage(image, 0, 0);
    base = srcCtx.getImageData(0, 0, w, h);
    baseImageDataCache.set(image, base);
  }

  const outCanvas = document.createElement("canvas");
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext("2d");
  const outData = outCtx.createImageData(w, h);
  const src = base.data;
  const dst = outData.data;
  for (let i = 0; i < src.length; i += 4) {
    dst[i] = (src[i] * r + 127) / 255;
    dst[i + 1] = (src[i + 1] * g + 127) / 255;
    dst[i + 2] = (src[i + 2] * b + 127) / 255;
    dst[i + 3] = src[i + 3];
  }
  outCtx.putImageData(outData, 0, 0);
  if (tintedTextureCache.size > 96) {
    const oldestKey = tintedTextureCache.keys().next().value;
    tintedTextureCache.delete(oldestKey);
  }
  tintedTextureCache.set(key, outCanvas);
  return outCanvas;
}

function drawTriangle(context, image, vertices, points) {
  const color = (vertices[0]?.color ?? 0xffffffff) >>> 0;
  const r = color & 255;
  const g = (color >>> 8) & 255;
  const b = (color >>> 16) & 255;
  const a = ((color >>> 24) & 255) / 255;
  if (a <= 0.001) return;

  if (!image || !image.complete || !image.naturalWidth) {
    context.fillStyle = `rgba(${r},${g},${b},${a})`;
    context.beginPath();
    context.moveTo(points[0].x, points[0].y);
    context.lineTo(points[1].x, points[1].y);
    context.lineTo(points[2].x, points[2].y);
    context.closePath();
    context.fill();
    return;
  }

  const source = vertices.map(vertex => ({
    x: vertex.u * image.naturalWidth,
    y: vertex.v * image.naturalHeight,
  }));
  const [s1, s2, s3] = source;
  const [d1, d2, d3] = points;
  const determinant =
    s1.x * (s2.y - s3.y) +
    s2.x * (s3.y - s1.y) +
    s3.x * (s1.y - s2.y);
  if (Math.abs(determinant) < 0.00001) return;

  const affine = (keyX, keyY) => {
    const aCoeff =
      (keyX(d1) * (s2.y - s3.y) +
        keyX(d2) * (s3.y - s1.y) +
        keyX(d3) * (s1.y - s2.y)) /
      determinant;
    const c =
      (keyX(d1) * (s3.x - s2.x) +
        keyX(d2) * (s1.x - s3.x) +
        keyX(d3) * (s2.x - s1.x)) /
      determinant;
    const e =
      (keyX(d1) * (s2.x * s3.y - s3.x * s2.y) +
        keyX(d2) * (s3.x * s1.y - s1.x * s3.y) +
        keyX(d3) * (s1.x * s2.y - s2.x * s1.y)) /
      determinant;
    const bCoeff =
      (keyY(d1) * (s2.y - s3.y) +
        keyY(d2) * (s3.y - s1.y) +
        keyY(d3) * (s1.y - s2.y)) /
      determinant;
    const d =
      (keyY(d1) * (s3.x - s2.x) +
        keyY(d2) * (s1.x - s3.x) +
        keyY(d3) * (s2.x - s1.x)) /
      determinant;
    const f =
      (keyY(d1) * (s2.x * s3.y - s3.x * s2.y) +
        keyY(d2) * (s3.x * s1.y - s1.x * s3.y) +
        keyY(d3) * (s1.x * s2.y - s2.x * s1.y)) /
      determinant;
    return [aCoeff, bCoeff, c, d, e, f];
  };
  const transform = affine(point => point.x, point => point.y);
  const drawSource = (r !== 255 || g !== 255 || b !== 255)
    ? getTintedTexture(image, r, g, b)
    : image;
  context.save();
  context.globalAlpha *= a;
  context.beginPath();
  context.moveTo(d1.x, d1.y);
  context.lineTo(d2.x, d2.y);
  context.lineTo(d3.x, d3.y);
  context.closePath();
  context.clip();
  context.setTransform(...transform);
  context.drawImage(drawSource, 0, 0);
  context.restore();
}

function parseBoneRgb(colorStr) {
  if (!colorStr) return null;
  const clean = colorStr.startsWith("#") ? colorStr.slice(1) : colorStr;
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b, a: 1 };
  }
  if (clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const aRaw = parseInt(clean.slice(6, 8), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || Number.isNaN(aRaw)) return null;
    if (r === 0 && g === 0 && b === 0 && aRaw === 0) return null;
    return { r, g, b, a: aRaw / 255 };
  }
  return null;
}

function parseBoneColor(colorStr, alpha = 0.85) {
  const rgb = parseBoneRgb(colorStr);
  if (!rgb) return null;
  const a = rgb.a * alpha;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${a.toFixed(2)})`;
}

function buildBoneWorldTransforms() {
  const bones = currentSummary?.bones ?? [];
  const result = [];
  for (let index = 0; index < bones.length; index += 1) {
    const source = bones[index];
    const bone = source;
    let matrix;
    if (typeof source.world_x === "number" && typeof source.a === "number") {
      matrix = {
        x: source.world_x,
        y: source.world_y,
        a: source.a,
        b: source.b,
        c: source.c,
        d: source.d,
      };
    } else {
      const rotation = (bone.rotation + bone.shear_x) * Math.PI / 180;
      const secondRotation = (bone.rotation + 90 + bone.shear_y) * Math.PI / 180;
      const la = Math.cos(rotation) * bone.scale_x;
      const lc = Math.sin(rotation) * bone.scale_x;
      const lb = Math.cos(secondRotation) * bone.scale_y;
      const ld = Math.sin(secondRotation) * bone.scale_y;
      const parent = bone.parent_index !== null && bone.parent_index !== undefined ? result[bone.parent_index] : null;
      matrix = parent
        ? {
            x: parent.x + parent.a * bone.x + parent.b * bone.y,
            y: parent.y + parent.c * bone.x + parent.d * bone.y,
            a: parent.a * la + parent.b * lc,
            b: parent.a * lb + parent.b * ld,
            c: parent.c * la + parent.d * lc,
            d: parent.c * lb + parent.d * ld,
          }
        : { x: bone.x, y: bone.y, a: la, b: lb, c: lc, d: ld };
    }
    const len = bone.length > 0 ? bone.length : 15;
    result.push({
      source,
      bone,
      index,
      ...matrix,
      endX: matrix.x + matrix.a * len,
      endY: matrix.y + matrix.c * len,
    });
  }
  return result;
}

function transformLocalPoint(matrix, x, y) {
  return {
    x: matrix.x + matrix.a * x + matrix.b * y,
    y: matrix.y + matrix.c * x + matrix.d * y,
  };
}

function inverseTransformPoint(matrix, x, y) {
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  if (Math.abs(determinant) < 1e-8) return null;
  const dx = x - matrix.x;
  const dy = y - matrix.y;
  return {
    x: (matrix.d * dx - matrix.b * dy) / determinant,
    y: (-matrix.c * dx + matrix.a * dy) / determinant,
  };
}

function getSlotBoneTransform(slotName, bones = viewportBones) {
  const slot = currentSummary?.slots?.find(item => item.name === slotName);
  const bone = bones.find(item => item.source.name === slot?.bone_name);
  return bone ?? { x: 0, y: 0, a: 1, b: 0, c: 0, d: 1 };
}

function getMeshWorldTransform(mesh, bones = viewportBones) {
  return getSlotBoneTransform(mesh.slot, bones);
}

function worldToCanvas(point) {
  if (!viewportTransform) return { x: 0, y: 0 };
  return {
    x: (point.x - viewportTransform.centerX) * viewportTransform.scale + viewportTransform.width / 2,
    y: viewportTransform.height / 2 - (point.y - viewportTransform.centerY) * viewportTransform.scale,
  };
}

function canvasToWorld(point) {
  if (!viewportTransform) return { x: 0, y: 0 };
  return {
    x: (point.x - viewportTransform.width / 2) / viewportTransform.scale + viewportTransform.centerX,
    y: (viewportTransform.height / 2 - point.y) / viewportTransform.scale + viewportTransform.centerY,
  };
}

function drawViewportAxes(context) {
  const origin = worldToCanvas({ x: 0, y: 0 });
  context.save();
  context.strokeStyle = "rgba(18, 19, 20, 0.62)";
  context.lineWidth = 1;
  context.beginPath();
  if (origin.x >= 0 && origin.x <= viewportTransform.width) {
    context.moveTo(origin.x, 0);
    context.lineTo(origin.x, viewportTransform.height);
  }
  if (origin.y >= 0 && origin.y <= viewportTransform.height) {
    context.moveTo(0, origin.y);
    context.lineTo(viewportTransform.width, origin.y);
  }
  context.stroke();
  context.restore();
}

function getCanvasPoint(event) {
  const rect = elements.workspaceCanvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * elements.workspaceCanvas.width / rect.width,
    y: (event.clientY - rect.top) * elements.workspaceCanvas.height / rect.height,
  };
}

function drawBoneGeometry(context, start, end, axis1End, axis2End, {
  hasLength = true,
  rgb = { r: 155, g: 155, b: 155, a: 1 },
  bodyAlpha = 0.88,
  ringColor = "rgba(220, 224, 232, 0.94)",
  selected = false,
  isIk = false,
  uiScale = 1,
} = {}) {
  const boneOpacity = Math.max(0, Math.min(1, rgb.a ?? 1));
  const bodyFill = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${bodyAlpha.toFixed(2)})`;
  const jointR = 5.5 * uiScale;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy);

  context.save();
  context.globalAlpha *= selected ? Math.max(0.08, boneOpacity) : boneOpacity;

  if (hasLength && dist > 2 * uiScale) {
    const ux = dx / dist;
    const uy = dy / dist;
    const px = -uy;
    const py = ux;
    const halfW = Math.min(5.5 * uiScale, Math.max(2.2 * uiScale, dist * 0.28));
    const baseDist = Math.min(jointR * 0.92, dist * 0.25);
    const shoulderDist = Math.min(baseDist + halfW * 1.15, baseDist + (dist - baseDist) * 0.35);

    context.beginPath();
    context.moveTo(start.x + ux * baseDist, start.y + uy * baseDist);
    context.lineTo(start.x + ux * shoulderDist + px * halfW, start.y + uy * shoulderDist + py * halfW);
    context.lineTo(end.x, end.y);
    context.lineTo(start.x + ux * shoulderDist - px * halfW, start.y + uy * shoulderDist - py * halfW);
    context.closePath();

    if (isIk) {
      if (selected) {
        context.strokeStyle = "#e5ffac";
        context.lineWidth = 4.0 * uiScale;
        context.stroke();
      }
      context.strokeStyle = "rgba(14, 16, 20, 0.92)";
      context.lineWidth = 2.9 * uiScale;
      context.stroke();
      context.strokeStyle = bodyFill;
      context.lineWidth = 1.9 * uiScale;
      context.stroke();
    } else {
      if (selected) {
        context.strokeStyle = "#e5ffac";
        context.lineWidth = 3.2 * uiScale;
        context.stroke();
      }
      context.strokeStyle = "rgba(14, 16, 20, 0.9)";
      context.lineWidth = 1.4 * uiScale;
      context.stroke();
      context.fillStyle = bodyFill;
      context.fill();
    }
  } else if (!hasLength || dist <= 2 * uiScale) {
    const crossLen = 8.5 * uiScale;
    const a1 = axis1End ?? { x: start.x + 10, y: start.y };
    const a2 = axis2End ?? { x: start.x, y: start.y - 10 };
    const len1 = Math.hypot(a1.x - start.x, a1.y - start.y) || 1;
    const len2 = Math.hypot(a2.x - start.x, a2.y - start.y) || 1;
    const u1x = (a1.x - start.x) / len1;
    const u1y = (a1.y - start.y) / len1;
    const u2x = (a2.x - start.x) / len2;
    const u2y = (a2.y - start.y) / len2;

    context.beginPath();
    context.moveTo(start.x - u1x * crossLen, start.y - u1y * crossLen);
    context.lineTo(start.x + u1x * crossLen, start.y + u1y * crossLen);
    context.moveTo(start.x - u2x * crossLen, start.y - u2y * crossLen);
    context.lineTo(start.x + u2x * crossLen, start.y + u2y * crossLen);
    context.strokeStyle = "rgba(14, 16, 20, 0.85)";
    context.lineWidth = 2.6 * uiScale;
    context.stroke();
    context.strokeStyle = bodyFill;
    context.lineWidth = 1.3 * uiScale;
    context.stroke();
  }

  // Joint ring at bone origin (hollow dark center + light-tinted ring + dark outline)
  if (selected) {
    context.beginPath();
    context.arc(start.x, start.y, jointR + 1.0 * uiScale, 0, Math.PI * 2);
    context.strokeStyle = "#e5ffac";
    context.lineWidth = 2.2 * uiScale;
    context.stroke();
  }

  context.beginPath();
  context.arc(start.x, start.y, jointR, 0, Math.PI * 2);
  context.fillStyle = "rgba(34, 36, 40, 0.92)";
  context.fill();
  context.strokeStyle = "rgba(14, 16, 20, 0.92)";
  context.lineWidth = 3.0 * uiScale;
  context.stroke();

  context.beginPath();
  context.arc(start.x, start.y, jointR, 0, Math.PI * 2);
  context.strokeStyle = ringColor;
  context.lineWidth = 1.9 * uiScale;
  context.stroke();

  context.beginPath();
  context.arc(start.x, start.y, Math.max(1.5, jointR - 1.2 * uiScale), 0, Math.PI * 2);
  context.fillStyle = "rgba(32, 34, 38, 0.92)";
  context.fill();
  context.restore();
}

function getBoneDirectionWorld(item, bones = viewportBones) {
  if ((item.a * item.a + item.c * item.c) > 1e-8) {
    return { x: item.a, y: item.c };
  }
  let totalDeg = 0;
  let cur = item;
  const guard = new Set();
  while (cur && !guard.has(cur.source.name)) {
    guard.add(cur.source.name);
    totalDeg += Number(cur.bone?.rotation ?? cur.source?.rotation ?? 0);
    const pIdx = cur.source?.parent_index;
    cur = pIdx !== null && pIdx !== undefined ? bones[pIdx] : null;
  }
  const rad = totalDeg * Math.PI / 180;
  return { x: Math.cos(rad), y: Math.sin(rad) };
}

function getScaleGizmoMetrics(originWorld, axisXWorld, project, uiScale = Math.min(window.devicePixelRatio || 1, 2)) {
  const originScreen = project(originWorld);
  const tip = project({
    x: originWorld.x + axisXWorld.x * 10,
    y: originWorld.y + axisXWorld.y * 10,
  });
  const dx = tip.x - originScreen.x;
  const dy = tip.y - originScreen.y;
  const len = Math.hypot(dx, dy);
  const rx = len > 1e-6 ? dx / len : 1;
  const ry = len > 1e-6 ? dy / len : 0;
  // Green Y-axis is always 90° earlier than Red X-axis (CCW in Spine world Y-up => (ry, -rx) on canvas Y-down).
  const gx = ry;
  const gy = -rx;
  return {
    originScreen,
    axisX: { x: rx, y: ry },
    axisY: { x: gx, y: gy },
    dTip: 5.5 * uiScale,
    dShoulder: 14.0 * uiScale,
    dEnd: 24.5 * uiScale,
    tipHalfW: 0.65 * uiScale,
    neckHalfW: 1.9 * uiScale,
    headHalfW: 5.4 * uiScale,
  };
}

function drawScaleHandleTab(context, originScreen, dir, metrics, baseFill, hoverFill, isHovered, uiScale) {
  const perp = { x: -dir.y, y: dir.x };
  const pt = (along, across) => ({
    x: originScreen.x + dir.x * along + perp.x * across,
    y: originScreen.y + dir.y * along + perp.y * across,
  });
  const { dTip, dShoulder, dEnd, tipHalfW, neckHalfW, headHalfW } = metrics;
  const neckD = dShoulder - 1.8 * uiScale;
  const tipPos = pt(dTip, tipHalfW);
  const tipNeg = pt(dTip, -tipHalfW);
  const neckPos = pt(neckD, neckHalfW);
  const neckNeg = pt(neckD, -neckHalfW);
  const shPos = pt(dShoulder, headHalfW);
  const shNeg = pt(dShoulder, -headHalfW);
  const endPos = pt(dEnd, headHalfW);
  const endNeg = pt(dEnd, -headHalfW);
  const ctrlPos = pt(dShoulder - 0.5 * uiScale, neckHalfW);
  const ctrlNeg = pt(dShoulder - 0.5 * uiScale, -neckHalfW);

  context.save();
  context.beginPath();
  context.moveTo(tipPos.x, tipPos.y);
  context.lineTo(neckPos.x, neckPos.y);
  context.quadraticCurveTo(ctrlPos.x, ctrlPos.y, shPos.x, shPos.y);
  context.lineTo(endPos.x, endPos.y);
  context.lineTo(endNeg.x, endNeg.y);
  context.lineTo(shNeg.x, shNeg.y);
  context.quadraticCurveTo(ctrlNeg.x, ctrlNeg.y, neckNeg.x, neckNeg.y);
  context.lineTo(tipNeg.x, tipNeg.y);
  context.closePath();

  if (isHovered) {
    context.strokeStyle = "#e5ffac";
    context.lineWidth = 3.2 * uiScale;
    context.stroke();
  }
  context.shadowColor = "rgba(0, 0, 0, 0.52)";
  context.shadowBlur = 3 * uiScale;
  context.fillStyle = isHovered ? hoverFill : baseFill;
  context.fill();
  context.shadowBlur = 0;
  context.strokeStyle = "rgba(10, 12, 16, 0.92)";
  context.lineWidth = 1.35 * uiScale;
  context.stroke();
  context.restore();
}

function pickScaleHandle(screenPoint, gizmo) {
  if (!gizmo) return null;
  const dx = screenPoint.x - gizmo.originScreen.x;
  const dy = screenPoint.y - gizmo.originScreen.y;
  const px = dx * gizmo.axisX.x + dy * gizmo.axisX.y;
  const py = dx * gizmo.axisY.x + dy * gizmo.axisY.y;
  const pad = 4;
  const inX = px >= gizmo.dTip - pad && px <= gizmo.dEnd + pad && Math.abs(py) <= gizmo.headHalfW + pad;
  const inY = py >= gizmo.dTip - pad && py <= gizmo.dEnd + pad && Math.abs(px) <= gizmo.headHalfW + pad;
  if (inX && inY) return Math.abs(py) <= Math.abs(px) ? "x" : "y";
  if (inX) return "x";
  if (inY) return "y";
  return null;
}

function drawTransformGizmo(context, originWorld, axisXWorld, tool, project, uiScale, hoveredAxis = null) {
  const start = project(originWorld);
  if (tool === "rotate") {
    context.save();
    context.strokeStyle = "rgba(196, 243, 107, 0.72)";
    context.lineWidth = 1.4 * uiScale;
    context.beginPath();
    context.arc(start.x, start.y, 22 * uiScale, 0, Math.PI * 2);
    context.stroke();
    context.beginPath();
    context.arc(start.x, start.y, 3.2 * uiScale, 0, Math.PI * 2);
    context.fillStyle = "#c4f36b";
    context.fill();
    context.restore();
  } else if (tool === "scale") {
    const metrics = getScaleGizmoMetrics(originWorld, axisXWorld, project, uiScale);
    drawScaleHandleTab(context, metrics.originScreen, metrics.axisY, metrics, "#00eb00", "#76ff76", hoveredAxis === "y", uiScale);
    drawScaleHandleTab(context, metrics.originScreen, metrics.axisX, metrics, "#ff0000", "#ff6666", hoveredAxis === "x", uiScale);
  } else if (tool === "move") {
    context.save();
    context.strokeStyle = "#72c9ff";
    context.lineWidth = 2 * uiScale;
    context.beginPath();
    context.moveTo(start.x, start.y);
    context.lineTo(start.x + 25 * uiScale, start.y);
    context.moveTo(start.x, start.y);
    context.lineTo(start.x, start.y - 25 * uiScale);
    context.stroke();
    context.beginPath();
    context.arc(start.x, start.y, 3.2 * uiScale, 0, Math.PI * 2);
    context.fillStyle = "#72c9ff";
    context.fill();
    context.restore();
  }
}

function getSelectedAttachmentCenterAndAxes(selAtt, bones = viewportBones, batches = lastBatches) {
  if (!selAtt) return null;
  const slotBone = getSlotBoneTransform(selAtt.slot, bones);
  const detail = findAttachmentDetail(selAtt.skin, selAtt.slot, selAtt.name);
  const batch = (batches ?? []).find(
    b => b.slot_name === selAtt.slot && b.attachment_name === selAtt.name,
  ) ?? null;

  let originWorld = null;
  if (batch?.vertices?.length) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of batch.vertices) {
      minX = Math.min(minX, v.x);
      maxX = Math.max(maxX, v.x);
      minY = Math.min(minY, v.y);
      maxY = Math.max(maxY, v.y);
    }
    originWorld = { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 };
  }

  let localOrigin = null;
  const verts = selAtt.meshInfo?.vertices;
  if (verts?.length) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [vx, vy] of verts) {
      minX = Math.min(minX, vx);
      maxX = Math.max(maxX, vx);
      minY = Math.min(minY, vy);
      maxY = Math.max(maxY, vy);
    }
    localOrigin = { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 };
  } else if (selAtt.kind === "region") {
    localOrigin = { x: detail?.x ?? 0, y: detail?.y ?? 0 };
  } else if (originWorld) {
    localOrigin = inverseTransformPoint(slotBone, originWorld.x, originWorld.y) ?? { x: 0, y: 0 };
  } else {
    localOrigin = { x: 0, y: 0 };
  }

  if (!originWorld) {
    originWorld = transformLocalPoint(slotBone, localOrigin.x, localOrigin.y);
  }

  const boneDir = getBoneDirectionWorld(slotBone, bones);
  const boneAngle = Math.atan2(boneDir.y, boneDir.x);
  const baseAttRotDeg = detail?.rotation ?? selAtt.meshInfo?.rotation ?? 0;
  const draftRotDeg = (draftAttachmentTransform && draftAttachmentTransform.slot === selAtt.slot && draftAttachmentTransform.name === selAtt.name)
    ? draftAttachmentTransform.dRot
    : 0;
  const worldAngle = boneAngle + ((baseAttRotDeg + draftRotDeg) * Math.PI) / 180;
  return {
    att: selAtt,
    slotBone,
    detail,
    batch,
    localOrigin,
    originWorld,
    axisXWorld: { x: Math.cos(worldAngle), y: Math.sin(worldAngle) },
  };
}

function activeGizmoTarget(bones = viewportBones, batches = lastBatches) {
  if (previewing || !currentSummary) return null;
  const uiScale = Math.min(window.devicePixelRatio || 1, 2);
  if (editorSelection?.type === "bone") {
    const bone = bones.find(b => b.source.name === editorSelection.key);
    if (!bone) return null;
    const originWorld = { x: bone.x, y: bone.y };
    const axisXWorld = getBoneDirectionWorld(bone, bones);
    return {
      targetType: "bone",
      bone,
      originWorld,
      axisXWorld,
      gizmo: getScaleGizmoMetrics(originWorld, axisXWorld, worldToCanvas, uiScale),
    };
  }
  if (editorSelection?.type === "attachment") {
    const att = selectedValidAttachmentTarget();
    const info = getSelectedAttachmentCenterAndAxes(att, bones, batches);
    if (!info) return null;
    return {
      targetType: "attachment",
      ...info,
      gizmo: getScaleGizmoMetrics(info.originWorld, info.axisXWorld, worldToCanvas, uiScale),
    };
  }
  return null;
}

function transformAttachmentPointWorld(point, draft) {
  const ux = point.x - draft.originWorld.x;
  const uy = point.y - draft.originWorld.y;
  const ax = draft.axisXWorld.x;
  const ay = draft.axisXWorld.y;
  const bx = -ay;
  const by = ax;
  const lx = (ux * ax + uy * ay) * draft.scaleFx;
  const ly = (ux * bx + uy * by) * draft.scaleFy;
  const rotRad = (draft.dRot * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);
  const rx = lx * cosR - ly * sinR;
  const ry = lx * sinR + ly * cosR;
  return {
    ...point,
    x: draft.originWorld.x + draft.worldDx + rx * ax + ry * bx,
    y: draft.originWorld.y + draft.worldDy + rx * ay + ry * by,
  };
}

function buildPreviewAttachmentBatches(batches, draft = draftAttachmentTransform) {
  if (!draft || !batches?.length) return batches;
  return batches.map(batch => {
    if (batch.slot_name !== draft.slot || batch.attachment_name !== draft.name) return batch;
    return {
      ...batch,
      vertices: batch.vertices.map(v => transformAttachmentPointWorld(v, draft)),
    };
  });
}

function drawSingleBone(context, item, project, uiScale, selected, isPrimary) {
  const start = project({ x: item.x, y: item.y });
  const end = project({ x: item.endX, y: item.endY });
  const rgb = parseBoneRgb(item.bone.color || item.source.color) ?? { r: 155, g: 155, b: 155, a: 1 };
  const ringR = Math.round(rgb.r + (255 - rgb.r) * 0.62);
  const ringG = Math.round(rgb.g + (255 - rgb.g) * 0.62);
  const ringB = Math.round(rgb.b + (255 - rgb.b) * 0.62);
  const ringColor = `rgba(${ringR}, ${ringG}, ${ringB}, 0.94)`;
  const hasLength = (item.source.length ?? 0) > 0.001;
  const axis1End = project({ x: item.x + item.a * 10, y: item.y + item.c * 10 });
  const axis2End = project({ x: item.x + item.b * 10, y: item.y + item.d * 10 });

  drawBoneGeometry(context, start, end, axis1End, axis2End, {
    hasLength,
    rgb,
    bodyAlpha: selected ? 0.96 : 0.88,
    ringColor,
    selected,
    isIk: Boolean(item.source.ik),
    uiScale,
  });

  if ((!previewing && isPrimary) || workspaceOptions.bones.showName) {
    const labelX = start.x + 10 * uiScale;
    const labelY = start.y - 8 * uiScale;
    context.font = `${Math.round(11 * uiScale)}px Segoe UI`;
    context.textAlign = "left";
    context.lineWidth = 3 * uiScale;
    context.strokeStyle = "rgba(15, 17, 22, 0.85)";
    context.strokeText(item.source.name, labelX, labelY);
    context.fillStyle = selected ? "#e5ffac" : "#eef0f7";
    context.fillText(item.source.name, labelX, labelY);
  }
  if (!previewing && isPrimary && ["rotate", "move", "scale"].includes(activeTool)) {
    drawTransformGizmo(
      context,
      { x: item.x, y: item.y },
      getBoneDirectionWorld(item),
      activeTool,
      project,
      uiScale,
      hoveredScaleHandle,
    );
  }
}

function drawMeshOverlay(context, selAtt, project, uiScale, batches = lastBatches) {
  const mesh = selAtt.meshInfo;
  const batch = batches.find(
    b => b.is_mesh && b.slot_name === selAtt.slot && b.attachment_name === selAtt.name,
  );
  const batchMatchesMesh = Boolean(batch && (!mesh || !mesh.vertex_count || batch.vertices.length === mesh.vertex_count));
  if (batchMatchesMesh && batch.indices.length >= 3) {
    const projected = batch.vertices.map(v => project({ x: v.x, y: v.y }));
    const seenEdges = new Set();
    context.beginPath();
    for (let i = 0; i + 2 < batch.indices.length; i += 3) {
      const i0 = batch.indices[i];
      const i1 = batch.indices[i + 1];
      const i2 = batch.indices[i + 2];
      for (const [a, b] of [[i0, i1], [i1, i2], [i2, i0]]) {
        if (!projected[a] || !projected[b]) continue;
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        context.moveTo(projected[a].x, projected[a].y);
        context.lineTo(projected[b].x, projected[b].y);
      }
    }
    context.strokeStyle = "rgba(74, 226, 245, 0.78)";
    context.lineWidth = 1.15 * uiScale;
    context.stroke();

    if (previewing || !mesh?.editable) {
      for (const screen of projected) {
        context.fillStyle = "#54e9ff";
        context.strokeStyle = "#121620";
        context.lineWidth = 1.2 * uiScale;
        context.beginPath();
        context.arc(screen.x, screen.y, 3.2 * uiScale, 0, Math.PI * 2);
        context.fill();
        context.stroke();
      }
    }
  }

  if (!previewing && mesh?.editable && (!batchMatchesMesh || batch.vertices.length === mesh.vertices.length)) {
    const transform = getMeshWorldTransform(mesh);
    const useLiveBatch = batchMatchesMesh && batch.vertices.length === mesh.vertices.length;
    mesh.vertices.forEach((vertex, index) => {
      const isDraggingVert = draftMeshVertex?.meshId === mesh.id && draftMeshVertex.index === index;
      const local = isDraggingVert
        ? draftMeshVertex
        : { x: vertex[0], y: vertex[1] };
      const world = (!isDraggingVert && useLiveBatch)
        ? { x: batch.vertices[index].x, y: batch.vertices[index].y }
        : transformLocalPoint(transform, local.x, local.y);
      const screen = project(world);
      viewportMeshVertices.push({ mesh, index, local: { ...local }, world, screen });
      context.fillStyle = isDraggingVert ? "#ffcf5b" : "#ff8fc8";
      context.strokeStyle = "#231822";
      context.lineWidth = 1.5 * uiScale;
      context.beginPath();
      context.arc(screen.x, screen.y, 4.8 * uiScale, 0, Math.PI * 2);
      context.fill();
      context.stroke();
    });
  }
}

function drawEditorOverlay(context, batches = lastBatches) {
  viewportBones = buildBoneWorldTransforms();
  viewportMeshVertices = [];
  if (!currentSummary) return;
  const project = worldToCanvas;
  const uiScale = Math.min(window.devicePixelRatio || 1, 2);
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";

  if (workspaceOptions.images.visible && workspaceOptions.images.showName) {
    context.font = `${Math.round(10 * uiScale)}px Segoe UI`;
    context.textAlign = "center";
    context.lineWidth = 2.8 * uiScale;
    for (const batch of batches) {
      const label = batch.attachment_name || batch.slot_name;
      if (!label || !batch.vertices.length) continue;
      let sx = 0;
      let sy = 0;
      for (const v of batch.vertices) {
        const p = project({ x: v.x, y: v.y });
        sx += p.x;
        sy += p.y;
      }
      const cx = sx / batch.vertices.length;
      const cy = sy / batch.vertices.length;
      context.strokeStyle = "rgba(12, 14, 20, 0.88)";
      context.strokeText(label, cx, cy);
      context.fillStyle = "#8fe8ff";
      context.fillText(label, cx, cy);
    }
  }

  const selAtt = selectedMeshOverlayInfo();
  if (selAtt) {
    drawMeshOverlay(context, selAtt, project, uiScale, batches);
  }

  if (workspaceOptions.bones.visible) {
    const primaryBoneName = !previewing && editorSelection?.type === "bone" ? editorSelection.key : null;
    for (const item of viewportBones) {
      if (previewing || !selectedBoneNames.has(item.source.name)) {
        drawSingleBone(context, item, project, uiScale, false, false);
      }
    }
    if (!previewing) {
      for (const item of viewportBones) {
        if (selectedBoneNames.has(item.source.name)) {
          drawSingleBone(context, item, project, uiScale, true, item.source.name === primaryBoneName);
        }
      }
    }
  }

  if (!previewing && editorSelection?.type === "attachment" && ["rotate", "move", "scale"].includes(activeTool)) {
    const targetAtt = selectedValidAttachmentTarget();
    const attTf = getSelectedAttachmentCenterAndAxes(targetAtt, viewportBones, batches);
    if (attTf) {
      drawTransformGizmo(
        context,
        attTf.originWorld,
        attTf.axisXWorld,
        activeTool,
        project,
        uiScale,
        hoveredScaleHandle,
      );
    }
  }

  if (!previewing && activeTool === "create-bone" && dragState?.kind === "create-bone" && dragState.end) {
    const start = project(dragState.start);
    const end = project(dragState.end);
    const dist = Math.hypot(end.x - start.x, end.y - start.y);
    drawBoneGeometry(
      context,
      start,
      end,
      { x: start.x + 10, y: start.y },
      { x: start.x, y: start.y - 10 },
      {
        hasLength: dist > 2 * uiScale,
        rgb: { r: 74, g: 226, b: 245, a: 0.95 },
        bodyAlpha: 0.9,
        ringColor: "#e5ffac",
        selected: true,
        isIk: false,
        uiScale,
      },
    );
  }
  if (!previewing && activeTool === "select" && dragState?.kind === "box-select" && dragState.endScreen) {
    const x = Math.min(dragState.startScreen.x, dragState.endScreen.x);
    const y = Math.min(dragState.startScreen.y, dragState.endScreen.y);
    const w = Math.abs(dragState.endScreen.x - dragState.startScreen.x);
    const h = Math.abs(dragState.endScreen.y - dragState.startScreen.y);
    context.fillStyle = "rgba(114, 201, 255, 0.14)";
    context.strokeStyle = "rgba(114, 201, 255, 0.85)";
    context.lineWidth = 1.2 * uiScale;
    context.setLineDash([4 * uiScale, 3 * uiScale]);
    context.fillRect(x, y, w, h);
    context.strokeRect(x, y, w, h);
    context.setLineDash([]);
  }
  context.restore();
}

function drawFrameOn(canvas, batches) {
  const effectiveBatches = draftAttachmentTransform
    ? buildPreviewAttachmentBatches(batches, draftAttachmentTransform)
    : batches;
  const context = canvas.getContext("2d");
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  const boneTransforms = buildBoneWorldTransforms();
  const batchVertices = effectiveBatches.flatMap(batch => batch.vertices);
  const points = batchVertices.map(vertex => ({ x: vertex.x, y: vertex.y }));
  for (const bone of boneTransforms) {
    points.push({ x: bone.x, y: bone.y }, { x: bone.endX, y: bone.endY });
  }
  const mesh = selectedAttachmentTarget()?.meshInfo ?? null;
  if (mesh?.editable && activeTool === "mesh") {
    const transform = getMeshWorldTransform(mesh, boneTransforms);
    for (let index = 0; index < mesh.vertices.length; index += 1) {
      const vertex = draftMeshVertex?.meshId === mesh.id && draftMeshVertex.index === index
        ? draftMeshVertex
        : { x: mesh.vertices[index][0], y: mesh.vertices[index][1] };
      points.push(transformLocalPoint(transform, vertex.x, vertex.y));
    }
  }
  if (!batchVertices.length && !boneTransforms.length) {
    if (canvas === elements.workspaceCanvas) {
      window.spineGpuRenderer?.clear();
    }
    drawEmptyPreview("Animation chưa tạo render mesh", canvas);
    viewportTransform = null;
    return;
  }
  const frameBounds = points.reduce(
    (result, point) => ({
      minX: Math.min(result.minX, point.x),
      maxX: Math.max(result.maxX, point.x),
      minY: Math.min(result.minY, point.y),
      maxY: Math.max(result.maxY, point.y),
    }),
    { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
  );
  const frameWidth = Math.max(frameBounds.maxX - frameBounds.minX, 1);
  const frameHeight = Math.max(frameBounds.maxY - frameBounds.minY, 1);
  if (
    !baseViewportBounds
    || ((baseViewportBounds.width <= 1 || baseViewportBounds.height <= 1) && (frameWidth > 1 || frameHeight > 1))
  ) {
    baseViewportBounds = {
      width: frameWidth,
      height: frameHeight,
      centerX: (frameBounds.minX + frameBounds.maxX) / 2,
      centerY: (frameBounds.minY + frameBounds.maxY) / 2,
    };
  }
  const width = baseViewportBounds.width;
  const height = baseViewportBounds.height;
  const centerX = baseViewportBounds.centerX;
  const centerY = baseViewportBounds.centerY;
  const fitScale = Math.min((canvas.width - 80) / width, (canvas.height - 80) / height);
  const locked = dragState?.camera;
  const camera = locked ?? viewportCamera;
  const scale = locked && locked.width === canvas.width && locked.height === canvas.height
    ? locked.scale
    : fitScale * (camera?.zoom ?? 1);
  viewportTransform = {
    scale,
    centerX: camera?.centerX ?? centerX,
    centerY: camera?.centerY ?? centerY,
    width: canvas.width,
    height: canvas.height,
  };
  const project = worldToCanvas;
  const gpuRendered =
    canvas === elements.workspaceCanvas &&
    Boolean(window.spineGpuRenderer?.isActive()) &&
    window.spineGpuRenderer.render(
      effectiveBatches,
      viewportTransform,
      workspaceOptions.images.visible,
      true,
    );
  if (!gpuRendered) {
    if (canvas === elements.workspaceCanvas) {
      window.spineGpuRenderer?.clear();
      drawViewportAxes(context);
    }
    if (canvas !== elements.workspaceCanvas || workspaceOptions.images.visible) {
      for (const batch of effectiveBatches) {
        const image = previewTextures[batch.page_index] ?? null;
        for (let index = 0; index + 2 < batch.indices.length; index += 3) {
          const triangle = batch.indices.slice(index, index + 3).map(vertexIndex => batch.vertices[vertexIndex]);
          if (triangle.some(vertex => !vertex)) continue;
          drawTriangle(context, image, triangle, triangle.map(project));
        }
      }
    }
  }
  if (!batchVertices.length) drawEmptyPreview("", canvas);
  if (canvas === elements.workspaceCanvas) drawEditorOverlay(context, effectiveBatches);
}

function drawFrame(batches) {
  lastBatches = batches;
  drawFrameOn(elements.previewCanvas, batches);
  if (elements.previewCanvas !== elements.workspaceCanvas) {
    drawFrameOn(elements.workspaceCanvas, batches);
  }
}

async function loadPreviewTextures(textures) {
  tintedTextureCache.clear();
  previewTextures = await Promise.all(
    textures.map(texture => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Không tải được texture atlas cho preview."));
      image.src = texture.data_url;
    })),
  );
  window.spineGpuRenderer?.setTextures(previewTextures);
}

async function renderSetupPose(input, redraw = true) {
  const frame = await invoke("workspace_frame", { input, atlas: selectedAtlas() });
  await loadPreviewTextures(frame.textures);
  if (frame.bones) syncSummaryBones(frame.bones);
  if (activeSkinNames.size > 0) {
    await applyActiveSkins(!redraw);
    return;
  }
  lastBatches = frame.batches;
  if (redraw) {
    drawFrame(frame.batches);
  }
}

async function refreshWorkspacePose(inputPath = requireInput()) {
  if (
    poseMode === "animate"
    && elements.workspaceAnimation?.value
    && currentSummary?.animations?.some(a => a.name === elements.workspaceAnimation.value)
  ) {
    await renderSetupPose(inputPath, false);
    await seekTimeline(timelineCurrentTime);
  } else {
    await renderSetupPose(inputPath, true);
  }
}

async function previewTick(timestamp) {
  if (!previewing) return;
  const fps = Math.max(1, Math.min(60, Number($("#previewFps").value) || 30));
  const interval = 1000 / fps;
  if (timestamp - lastPreviewTick >= interval) {
    const delta = Math.min((timestamp - (lastPreviewTick || timestamp)) / 1000, 0.1);
    lastPreviewTick = timestamp;
    const gen = previewGeneration;
    try {
      const frame = await invoke("next_preview_frame", { delta });
      if (!previewing || gen !== previewGeneration) return;
      if (frame?.bones) syncSummaryBones(frame.bones);
      drawFrame(frame.batches);
      const anim = elements.workspaceAnimation.value;
      const animTimelines = currentSummary?.timelines.filter(item => item.animation === anim) ?? [];
      const { lastKeyTime, animDuration } = lastKeyframeInfo(anim, animTimelines);
      const playEnd = lastKeyTime;
      const loop = $("#workspaceLoop").checked;
      let nextTime = timelineCurrentTime + delta;
      if (playEnd > 0.0005) {
        if (nextTime >= playEnd - 1e-4) {
          if (loop) {
            nextTime = nextTime % playEnd;
            if (Math.abs(playEnd - animDuration) > 0.004) {
              try {
                await invoke("start_preview", {
                  input: requireInput(),
                  atlas: selectedAtlas(),
                  animation: anim,
                  looping: true,
                  startTime: nextTime,
                });
              } catch (_) {}
              if (!previewing || gen !== previewGeneration) return;
            }
          } else {
            stopPreview();
            await seekTimeline(playEnd);
            return;
          }
        }
      } else {
        stopPreview();
        await seekTimeline(0);
        return;
      }
      setTimelineTime(nextTime);
    } catch (error) {
      stopPreview();
      setMessage(String(error), true);
      return;
    }
  }
  if (previewing) animationFrame = requestAnimationFrame(previewTick);
}

function distanceToSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

function pointInTriangle(pt, p0, p1, p2) {
  const s = (p0.x - p2.x) * (pt.y - p2.y) - (p0.y - p2.y) * (pt.x - p2.x);
  const t = (p1.x - p0.x) * (pt.y - p0.y) - (p1.y - p0.y) * (pt.x - p0.x);
  if ((s < 0) !== (t < 0) && s !== 0 && t !== 0) return false;
  const d = (p2.x - p1.x) * (pt.y - p1.y) - (p2.y - p1.y) * (pt.x - p1.x);
  return d === 0 || (d < 0) === (s + t <= 0);
}

function pickAttachment(screenPoint) {
  for (let b = lastBatches.length - 1; b >= 0; b--) {
    const batch = lastBatches[b];
    if (!batch.attachment_name && !batch.slot_name) continue;
    for (let i = 0; i + 2 < batch.indices.length; i += 3) {
      const v0 = batch.vertices[batch.indices[i]];
      const v1 = batch.vertices[batch.indices[i + 1]];
      const v2 = batch.vertices[batch.indices[i + 2]];
      if (!v0 || !v1 || !v2) continue;
      const p0 = worldToCanvas(v0);
      const p1 = worldToCanvas(v1);
      const p2 = worldToCanvas(v2);
      if (pointInTriangle(screenPoint, p0, p1, p2)) {
        const entry = (currentSummary?.skin_attachments ?? []).find(
          e => e.slot_name === batch.slot_name && e.attachment_name === batch.attachment_name,
        );
        return {
          slot: batch.slot_name,
          name: batch.attachment_name,
          kind: entry?.attachment_type || (batch.is_mesh ? "mesh" : "region"),
          skin: entry?.skin_name || "default",
        };
      }
    }
  }
  return null;
}

function pickBone(screenPoint) {
  let closest = null;
  for (const bone of viewportBones) {
    const start = worldToCanvas({ x: bone.x, y: bone.y });
    const distance = (bone.source.length ?? 0) > 0.001
      ? distanceToSegment(screenPoint, start, worldToCanvas({ x: bone.endX, y: bone.endY }))
      : Math.hypot(screenPoint.x - start.x, screenPoint.y - start.y);
    if (distance <= 12 && (!closest || distance < closest.distance)) {
      closest = { bone, distance };
    }
  }
  return closest?.bone ?? null;
}

function inverseTransformVector(matrix, x, y) {
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  if (Math.abs(determinant) < 1e-8) return null;
  return {
    x: (matrix.d * x - matrix.b * y) / determinant,
    y: (-matrix.c * x + matrix.a * y) / determinant,
  };
}

function selectedParentTransform(bone) {
  if (bone.source.parent_index === null) {
    return { x: 0, y: 0, a: 1, b: 0, c: 0, d: 1 };
  }
  return viewportBones[bone.source.parent_index] ?? { x: 0, y: 0, a: 1, b: 0, c: 0, d: 1 };
}

function eventPointToWorld(event) {
  return canvasToWorld(getCanvasPoint(event));
}

function initScaleDragFields(gizmo, startScreen, scaleMode = "xy") {
  const svx = startScreen.x - gizmo.originScreen.x;
  const svy = startScreen.y - gizmo.originScreen.y;
  return {
    scaleMode,
    originScreen: gizmo.originScreen,
    scaleAxisX: gizmo.axisX,
    scaleAxisY: gizmo.axisY,
    startProjX: svx * gizmo.axisX.x + svy * gizmo.axisX.y,
    startProjY: svx * gizmo.axisY.x + svy * gizmo.axisY.y,
    startRadial: Math.hypot(svx, svy),
  };
}

function computeScaleDragFactors(drag, screenPoint, uiScale = Math.min(window.devicePixelRatio || 1, 2)) {
  const cvx = screenPoint.x - drag.originScreen.x;
  const cvy = screenPoint.y - drag.originScreen.y;
  if (drag.scaleMode === "x") {
    const curProj = cvx * drag.scaleAxisX.x + cvy * drag.scaleAxisX.y;
    const ref = Math.max(Math.abs(drag.startProjX), 52 * uiScale);
    return { factorX: 1 + (curProj - drag.startProjX) / ref, factorY: 1 };
  }
  if (drag.scaleMode === "y") {
    const curProj = cvx * drag.scaleAxisY.x + cvy * drag.scaleAxisY.y;
    const ref = Math.max(Math.abs(drag.startProjY), 52 * uiScale);
    return { factorX: 1, factorY: 1 + (curProj - drag.startProjY) / ref };
  }
  const curRadial = Math.hypot(cvx, cvy);
  const denom = Math.max(drag.startRadial, 32 * uiScale);
  const factor = Math.max(0.01, (denom + (curRadial - drag.startRadial)) / denom);
  return { factorX: factor, factorY: factor };
}

function startAttachmentTransformDrag(event, attCtx, scaleMode, hitOnStart, additive, screen, world, camera) {
  const startAngleDeg = Math.hypot(world.x - attCtx.originWorld.x, world.y - attCtx.originWorld.y) > 1e-6
    ? Math.atan2(world.y - attCtx.originWorld.y, world.x - attCtx.originWorld.x) * 180 / Math.PI
    : 0;
  dragState = {
    kind: "attachment",
    tool: activeTool,
    att: attCtx.att,
    slotBone: attCtx.slotBone,
    localOrigin: attCtx.localOrigin,
    originWorld: attCtx.originWorld,
    axisXWorld: attCtx.axisXWorld,
    baseValues: getAttachmentLocalTransformValues(attCtx.att),
    start: world,
    startAngleDeg,
    startClientX: event.clientX,
    startClientY: event.clientY,
    lastClientX: event.clientX,
    lastClientY: event.clientY,
    hitOnStart,
    hasMoved: false,
    additive,
    camera,
    ...initScaleDragFields(attCtx.gizmo, screen, scaleMode),
  };
  elements.workspaceCanvas.setPointerCapture(event.pointerId);
}

function startCanvasDrag(event) {
  if (!currentSummary || !viewportTransform) return;
  if (event.button === 2) {
    event.preventDefault();
    dragState = {
      kind: "pan",
      lastClientX: event.clientX,
      lastClientY: event.clientY,
    };
    elements.workspaceCanvas.setPointerCapture(event.pointerId);
    return;
  }
  if (event.button !== 0) return;
  if (previewing) {
    setMessage("Hãy dừng animation trước khi chỉnh sửa trên canvas.", true);
    return;
  }
  lastInteractionScope = "viewport";
  const screen = getCanvasPoint(event);
  const world = canvasToWorld(screen);
  const camera = { ...viewportTransform };
  if (activeTool === "create-bone") {
    if (!currentSummary.editable) return;
    const parentName = editorSelection?.type === "bone" ? editorSelection.key : null;
    dragState = { kind: "create-bone", start: world, end: world, parentName, camera };
    elements.workspaceCanvas.setPointerCapture(event.pointerId);
    drawFrame(lastBatches);
    return;
  }
  const selMeshAtt = selectedMeshOverlayInfo();
  if (selMeshAtt?.meshInfo?.editable && (activeTool === "mesh" || activeTool === "select")) {
    const vertex = viewportMeshVertices
      .map(item => ({ ...item, distance: Math.hypot(item.screen.x - screen.x, item.screen.y - screen.y) }))
      .filter(item => item.mesh.id === selMeshAtt.meshInfo.id && item.distance <= 10)
      .sort((left, right) => left.distance - right.distance)[0];
    if (vertex) {
      draftMeshVertex = { meshId: selMeshAtt.meshInfo.id, index: vertex.index, ...vertex.local };
      dragState = {
        kind: "mesh",
        mesh: selMeshAtt.meshInfo,
        index: vertex.index,
        transform: getMeshWorldTransform(selMeshAtt.meshInfo),
        camera,
      };
      elements.workspaceCanvas.setPointerCapture(event.pointerId);
      drawFrame(lastBatches);
      return;
    }
  }
  if (activeTool === "mesh") {
    const hitAtt = pickAttachment(screen);
    if (!selMeshAtt || !hitAtt || hitAtt.slot !== selMeshAtt.slot || hitAtt.name !== selMeshAtt.name) {
      if (editorSelection) {
        clearEditorSelection();
      } else {
        setMessage("Chọn một unweighted mesh attachment trong Skeleton Tree để kéo vertex.", true);
      }
    }
    return;
  }

  const hit = workspaceOptions.bones.selectable ? pickBone(screen) : null;
  const additive = event.ctrlKey || event.metaKey || event.shiftKey;
  if (activeTool === "select") {
    if (hit) {
      selectBone(currentSummary.bones[hit.index], { mode: additive ? "toggle" : "replace" });
      return;
    }
    if (!additive && workspaceOptions.images.selectable && workspaceOptions.images.visible) {
      const hitAtt = pickAttachment(screen);
      if (hitAtt) {
        selectAttachment(hitAtt);
        return;
      }
    }
    dragState = { kind: "box-select", startScreen: screen, endScreen: screen, additive };
    elements.workspaceCanvas.setPointerCapture(event.pointerId);
    return;
  }
  if (!["move", "rotate", "scale"].includes(activeTool) || !currentSummary.editable) return;

  const uiScale = Math.min(window.devicePixelRatio || 1, 2);
  const currentGizmo = activeTool === "scale" ? activeGizmoTarget() : null;
  const scaleHandleHit = currentGizmo ? pickScaleHandle(screen, currentGizmo.gizmo) : null;
  if (scaleHandleHit && currentGizmo) {
    if (currentGizmo.targetType === "attachment") {
      startAttachmentTransformDrag(event, currentGizmo, scaleHandleHit, true, additive, screen, world, camera);
      return;
    }
    if (currentGizmo.targetType === "bone" && currentGizmo.bone) {
      const selected = currentBone() ?? currentSummary.bones[currentGizmo.bone.index];
      const selectedTransform = currentGizmo.bone;
      const parent = selectedParentTransform(selectedTransform);
      const activeBones = selectedBoneNames.has(selected.name) ? selectedBoneObjects() : [selected];
      const dragBones = activeBones.map(item => {
        const tf = viewportBones.find(vb => vb.source.name === item.name);
        return {
          bone: item,
          parent: tf ? selectedParentTransform(tf) : { x: 0, y: 0, a: 1, b: 0, c: 0, d: 1 },
          origin: tf ? { x: tf.x, y: tf.y } : { x: 0, y: 0 },
          original: {
            x: item.x,
            y: item.y,
            rotation: item.rotation,
            scale_x: item.scale_x,
            scale_y: item.scale_y,
          },
        };
      });
      dragState = {
        kind: "bone",
        tool: activeTool,
        bone: selected,
        bones: dragBones,
        preservedBoneNames: dragBones.map(db => db.bone.name),
        parent,
        origin: { x: selectedTransform.x, y: selectedTransform.y },
        generation: ++bonePreviewGeneration,
        start: world,
        startAngleDeg: 0,
        totalScaleFactor: 1,
        startClientX: event.clientX,
        startClientY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        hitOnStart: true,
        hasMoved: false,
        additive,
        original: { ...selected },
        camera,
        ...initScaleDragFields(currentGizmo.gizmo, screen, scaleHandleHit),
      };
      elements.workspaceCanvas.setPointerCapture(event.pointerId);
      return;
    }
  }

  let selected = editorSelection?.type === "bone"
    ? currentSummary.bones.find(bone => bone.name === editorSelection.key)
    : null;
  const hitBone = hit ? currentSummary.bones[hit.index] : null;
  if (hitBone) {
    if (selectedBoneNames.has(hitBone.name)) {
      selected = hitBone;
      selectedBoneName = hitBone.name;
      editorSelection = { type: "bone", key: hitBone.name };
      lastSelectedTreeBoneName = hitBone.name;
      markTreeSelection();
      updateEditorTools();
    } else if (!selected || selected.name !== hitBone.name) {
      selected = hitBone;
      selectBone(selected);
    }
  }
  if (!selected && editorSelection?.type === "attachment") {
    const attCtx = activeGizmoTarget();
    if (attCtx?.targetType === "attachment") {
      const hitAtt = workspaceOptions.images.visible ? pickAttachment(screen) : null;
      const hitSelf = Boolean(hitAtt && hitAtt.slot === attCtx.att.slot && hitAtt.name === attCtx.att.name);
      startAttachmentTransformDrag(event, attCtx, "xy", hitSelf, additive, screen, world, camera);
      return;
    }
  }
  if (!selected) {
    if (!additive && workspaceOptions.images.selectable && workspaceOptions.images.visible) {
      const hitAtt = pickAttachment(screen);
      if (hitAtt) {
        selectAttachment(hitAtt);
        return;
      }
    }
    if (editorSelection) {
      clearEditorSelection();
    } else {
      setMessage("Chọn bone hoặc attachment trước khi dùng Transform.", true);
    }
    return;
  }
  const selectedTransform = viewportBones.find(bone => bone.source.name === selected.name);
  if (!selectedTransform) return;
  const parent = selectedParentTransform(selectedTransform);
  const startDir = inverseTransformVector(
    parent,
    world.x - selectedTransform.x,
    world.y - selectedTransform.y,
  );
  const startAngleDeg = startDir && Math.hypot(startDir.x, startDir.y) > 1e-6
    ? Math.atan2(startDir.y, startDir.x) * 180 / Math.PI
    : 0;
  const activeBones = selectedBoneNames.has(selected.name) ? selectedBoneObjects() : [selected];
  const dragBones = activeBones.map(item => {
    const tf = viewportBones.find(vb => vb.source.name === item.name);
    return {
      bone: item,
      parent: tf ? selectedParentTransform(tf) : { x: 0, y: 0, a: 1, b: 0, c: 0, d: 1 },
      origin: tf ? { x: tf.x, y: tf.y } : { x: 0, y: 0 },
      original: {
        x: item.x,
        y: item.y,
        rotation: item.rotation,
        scale_x: item.scale_x,
        scale_y: item.scale_y,
      },
    };
  });
  const boneGizmo = getScaleGizmoMetrics(
    { x: selectedTransform.x, y: selectedTransform.y },
    getBoneDirectionWorld(selectedTransform),
    worldToCanvas,
    uiScale,
  );
  dragState = {
    kind: "bone",
    tool: activeTool,
    bone: selected,
    bones: dragBones,
    preservedBoneNames: dragBones.map(db => db.bone.name),
    parent,
    origin: { x: selectedTransform.x, y: selectedTransform.y },
    generation: ++bonePreviewGeneration,
    start: world,
    startAngleDeg,
    totalScaleFactor: 1,
    startClientX: event.clientX,
    startClientY: event.clientY,
    lastClientX: event.clientX,
    lastClientY: event.clientY,
    hitOnStart: Boolean(hitBone),
    hasMoved: false,
    additive,
    original: {
      x: selected.x,
      y: selected.y,
      rotation: selected.rotation,
      scale_x: selected.scale_x,
      scale_y: selected.scale_y,
    },
    camera,
    ...initScaleDragFields(boneGizmo, screen, "xy"),
  };
  elements.workspaceCanvas.setPointerCapture(event.pointerId);
}

function moveCanvasDrag(event) {
  if (!dragState) {
    if (!previewing && activeTool === "scale" && currentSummary && viewportTransform) {
      const gizmoCtx = activeGizmoTarget();
      const nextHover = gizmoCtx ? pickScaleHandle(getCanvasPoint(event), gizmoCtx.gizmo) : null;
      elements.workspaceCanvas.style.cursor = nextHover ? "pointer" : "";
      if (nextHover !== hoveredScaleHandle) {
        hoveredScaleHandle = nextHover;
        drawFrame(lastBatches);
      }
    } else if (hoveredScaleHandle || elements.workspaceCanvas.style.cursor) {
      const hadHover = hoveredScaleHandle !== null;
      hoveredScaleHandle = null;
      elements.workspaceCanvas.style.cursor = "";
      if (hadHover && currentSummary) drawFrame(lastBatches);
    }
    return;
  }
  if (dragState.kind === "box-select") {
    dragState.endScreen = getCanvasPoint(event);
    drawFrame(lastBatches);
    return;
  }
  if (dragState.kind === "pan") {
    const dx = event.clientX - dragState.lastClientX;
    const dy = event.clientY - dragState.lastClientY;
    dragState.lastClientX = event.clientX;
    dragState.lastClientY = event.clientY;
    const canvasRect = elements.workspaceCanvas.getBoundingClientRect();
    const scaleX = elements.workspaceCanvas.width / (canvasRect.width || 1);
    const scaleY = elements.workspaceCanvas.height / (canvasRect.height || 1);
    const deltaX = (dx * scaleX) / viewportTransform.scale;
    const deltaY = (dy * scaleY) / viewportTransform.scale;
    const zoom = viewportCamera?.zoom ?? 1;
    viewportCamera = {
      zoom,
      centerX: (viewportCamera?.centerX ?? viewportTransform.centerX) - deltaX,
      centerY: (viewportCamera?.centerY ?? viewportTransform.centerY) + deltaY,
    };
    drawFrame(lastBatches);
    return;
  }
  const world = eventPointToWorld(event);
  if (dragState.kind === "create-bone") {
    dragState.end = world;
  } else if (dragState.kind === "bone") {
    if (!dragState.hasMoved && Math.hypot(event.clientX - dragState.startClientX, event.clientY - dragState.startClientY) < 4) {
      return;
    }
    dragState.hasMoved = true;
    const worldDx = world.x - dragState.start.x;
    const worldDy = world.y - dragState.start.y;
    let deltaAngle = 0;
    let scaleFactors = { factorX: 1, factorY: 1 };
    if (dragState.tool === "rotate") {
      const direction = inverseTransformVector(
        dragState.parent,
        world.x - dragState.origin.x,
        world.y - dragState.origin.y,
      );
      if (direction && Math.hypot(direction.x, direction.y) > 1e-6) {
        const curAngleDeg = Math.atan2(direction.y, direction.x) * 180 / Math.PI;
        deltaAngle = ((curAngleDeg - dragState.startAngleDeg + 180) % 360 + 360) % 360 - 180;
      }
    } else if (dragState.tool === "scale") {
      const uiScale = Math.min(window.devicePixelRatio || 1, 2);
      scaleFactors = computeScaleDragFactors(dragState, getCanvasPoint(event), uiScale);
    }
    const transforms = (dragState.bones ?? []).map(db => {
      const entry = { name: db.bone.name, ...db.original };
      if (dragState.tool === "move") {
        const localDelta = inverseTransformVector(db.parent, worldDx, worldDy);
        if (localDelta) {
          entry.x += localDelta.x;
          entry.y += localDelta.y;
        }
      } else if (dragState.tool === "rotate") {
        entry.rotation += deltaAngle;
      } else if (dragState.tool === "scale") {
        entry.scale_x = Math.abs(entry.scale_x) > 1e-6
          ? entry.scale_x * scaleFactors.factorX
          : (scaleFactors.factorX - 1);
        entry.scale_y = Math.abs(entry.scale_y) > 1e-6
          ? entry.scale_y * scaleFactors.factorY
          : (scaleFactors.factorY - 1);
      }
      return entry;
    });
    dragState.lastClientX = event.clientX;
    dragState.lastClientY = event.clientY;
    draftBoneTransforms = transforms;
    draftBoneTransform = transforms.find(t => t.name === dragState.bone.name) ?? transforms[0] ?? null;
    if (draftBoneTransform) updateTransformControls(draftBoneTransform);
    if (transforms.length && (dragState.tool === "rotate" || dragState.tool === "move" || dragState.tool === "scale")) {
      queueBonePreview(transforms, dragState.generation);
    }
    return;
  } else if (dragState.kind === "attachment") {
    if (!dragState.hasMoved && Math.hypot(event.clientX - dragState.startClientX, event.clientY - dragState.startClientY) < 4) {
      return;
    }
    dragState.hasMoved = true;
    if (!isAttachmentTransformEditable(dragState.att)) {
      dragState.blockedReason = `Attachment loại "${dragState.att.kind}" không hỗ trợ Transform trực tiếp.`;
      return;
    }
    let worldDx = 0;
    let worldDy = 0;
    let dx = 0;
    let dy = 0;
    let dRot = 0;
    let scaleFx = 1;
    let scaleFy = 1;
    if (dragState.tool === "move") {
      worldDx = world.x - dragState.start.x;
      worldDy = world.y - dragState.start.y;
      const localDelta = inverseTransformVector(dragState.slotBone, worldDx, worldDy);
      if (localDelta) {
        dx = localDelta.x;
        dy = localDelta.y;
      }
    } else if (dragState.tool === "rotate") {
      const vx = world.x - dragState.originWorld.x;
      const vy = world.y - dragState.originWorld.y;
      if (Math.hypot(vx, vy) > 1e-6) {
        const curAngleDeg = Math.atan2(vy, vx) * 180 / Math.PI;
        let delta = ((curAngleDeg - dragState.startAngleDeg + 180) % 360 + 360) % 360 - 180;
        const det = dragState.slotBone.a * dragState.slotBone.d - dragState.slotBone.b * dragState.slotBone.c;
        if (det < 0) delta = -delta;
        dRot = delta;
      }
    } else if (dragState.tool === "scale") {
      const uiScale = Math.min(window.devicePixelRatio || 1, 2);
      const factors = computeScaleDragFactors(dragState, getCanvasPoint(event), uiScale);
      scaleFx = factors.factorX;
      scaleFy = factors.factorY;
    }
    const base = dragState.baseValues ?? { x: 0, y: 0, rotation: 0, scale_x: 1, scale_y: 1 };
    draftAttachmentTransform = {
      slot: dragState.att.slot,
      name: dragState.att.name,
      skin: dragState.att.skin,
      originWorld: dragState.originWorld,
      axisXWorld: dragState.axisXWorld,
      worldDx,
      worldDy,
      dx,
      dy,
      dRot,
      scaleFx,
      scaleFy,
      previewValues: {
        x: base.x + dx,
        y: base.y + dy,
        rotation: base.rotation + dRot,
        scale_x: base.scale_x * scaleFx,
        scale_y: base.scale_y * scaleFy,
      },
    };
    dragState.lastClientX = event.clientX;
    dragState.lastClientY = event.clientY;
    updateTransformControls(null, dragState.att);
  } else if (dragState.kind === "mesh") {
    const local = inverseTransformPoint(dragState.transform, world.x, world.y);
    if (local) draftMeshVertex = { meshId: dragState.mesh.id, index: dragState.index, ...local };
  }
  drawFrame(lastBatches);
}

function queueBonePreview(transforms, generation) {
  const list = Array.isArray(transforms) ? transforms : [transforms];
  pendingBonePreview = { transforms: list, generation };
  if (bonePreviewPromise) return;
  bonePreviewPromise = (async () => {
    while (pendingBonePreview) {
      const request = pendingBonePreview;
      pendingBonePreview = null;
      try {
        const anim = poseMode === "animate" ? (elements.workspaceAnimation?.value || null) : null;
        const frame = await invoke("preview_pose_bone_transforms", {
          input: requireInput(),
          atlas: selectedAtlas(),
          animation: anim,
          time: anim ? timelineCurrentTime : null,
          transforms: request.transforms.map(t => ({
            bone: t.name,
            x: t.x,
            y: t.y,
            rotation: t.rotation,
            scale_x: t.scale_x,
            scale_y: t.scale_y,
          })),
        });
        if (request.generation === bonePreviewGeneration && dragState?.kind === "bone") {
          if (frame?.bones) syncSummaryBones(frame.bones);
          lastBatches = frame.batches;
          drawFrame(lastBatches);
        }
      } catch (error) {
        if (request.generation === bonePreviewGeneration) setMessage(String(error), true);
      }
    }
  })().finally(() => {
    bonePreviewPromise = null;
    if (pendingBonePreview) {
      queueBonePreview(pendingBonePreview.transforms, pendingBonePreview.generation);
    }
  });
}

async function stopLiveBonePreview() {
  bonePreviewGeneration += 1;
  pendingBonePreview = null;
  if (bonePreviewPromise) await bonePreviewPromise;
}

async function resetWorkspacePose() {
  const frame = await invoke("workspace_frame", {
    input: requireInput(),
    atlas: selectedAtlas(),
  });
  if (frame.bones) syncSummaryBones(frame.bones);
  lastBatches = frame.batches;
  drawFrame(lastBatches);
}

function uniqueBoneName() {
  const names = new Set((currentSummary?.bones ?? []).map(bone => bone.name));
  let suffix = names.size + 1;
  let name = `bone_${suffix}`;
  while (names.has(name)) name = `bone_${++suffix}`;
  return name;
}

async function finishCanvasDrag(event) {
  if (!dragState) return;
  const drag = dragState;
  if (drag.kind === "pan") {
    dragState = null;
    try { elements.workspaceCanvas.releasePointerCapture(event.pointerId); } catch (_) {}
    return;
  }
  if (drag.kind === "box-select") {
    const endScreen = getCanvasPoint(event);
    dragState = null;
    try { elements.workspaceCanvas.releasePointerCapture(event.pointerId); } catch (_) {}
    const moved = Math.hypot(endScreen.x - drag.startScreen.x, endScreen.y - drag.startScreen.y);
    if (moved < 5) {
      if (!drag.additive) clearEditorSelection();
      else drawFrame(lastBatches);
      return;
    }
    const minX = Math.min(drag.startScreen.x, endScreen.x);
    const maxX = Math.max(drag.startScreen.x, endScreen.x);
    const minY = Math.min(drag.startScreen.y, endScreen.y);
    const maxY = Math.max(drag.startScreen.y, endScreen.y);
    const inRect = p => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
    const matched = [];
    if (workspaceOptions.bones.selectable) {
      for (const bone of viewportBones) {
        const start = worldToCanvas({ x: bone.x, y: bone.y });
        if ((bone.source.length ?? 0) <= 0.001) {
          if (inRect(start)) matched.push(bone.source.name);
          continue;
        }
        const end = worldToCanvas({ x: bone.endX, y: bone.endY });
        let hitBox = false;
        for (let t = 0; t <= 1.001; t += 0.25) {
          const pt = { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
          if (inRect(pt)) {
            hitBox = true;
            break;
          }
        }
        if (hitBox) matched.push(bone.source.name);
      }
    }
    selectMultipleBones(matched, drag.additive);
    return;
  }
  const world = eventPointToWorld(event);
  dragState = null;
  if (drag.kind === "bone") await stopLiveBonePreview();
  try {
    if (drag.kind === "create-bone") {
      const parent = drag.parentName
        ? viewportBones.find(item => item.source.name === drag.parentName)
        : null;
      const parentMatrix = parent ?? { x: 0, y: 0, a: 1, b: 0, c: 0, d: 1 };
      const start = inverseTransformPoint(parentMatrix, drag.start.x, drag.start.y);
      const end = inverseTransformPoint(parentMatrix, world.x, world.y);
      if (!start || !end) throw new Error("Không thể tạo bone trong hệ tọa độ parent.");
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      if (length < 0.01) throw new Error("Kéo dài hơn một chút để tạo bone.");
      openBoneCreateModal({
        parentName: drag.parentName,
        x: start.x,
        y: start.y,
        rotation: Math.atan2(dy, dx) * 180 / Math.PI,
        length,
      });
      setMessage("Nhập tên cho bone mới.");
    } else if (drag.kind === "bone" && !draftBoneTransform) {
      if (!drag.hitOnStart && !drag.additive) {
        const hitAtt = (workspaceOptions.images.selectable && workspaceOptions.images.visible)
          ? pickAttachment(getCanvasPoint(event))
          : null;
        if (hitAtt) selectAttachment(hitAtt);
        else clearEditorSelection();
      }
    } else if (drag.kind === "attachment") {
      if (drag.blockedReason && drag.hasMoved) {
        draftAttachmentTransform = null;
        setMessage(drag.blockedReason, true);
        drawFrame(lastBatches);
        return;
      }
      if (!draftAttachmentTransform) {
        if (!drag.hitOnStart && !drag.additive) {
          const hitAtt = (workspaceOptions.images.selectable && workspaceOptions.images.visible)
            ? pickAttachment(getCanvasPoint(event))
            : null;
          if (hitAtt) selectAttachment(hitAtt);
          else clearEditorSelection();
        }
        return;
      }
      const draft = draftAttachmentTransform;
      draftAttachmentTransform = null;
      const summary = await invoke("apply_attachment_transform", {
        input: requireInput(),
        atlas: selectedAtlas(),
        skin: draft.skin,
        slot: draft.slot,
        attachment: draft.name,
        dx: draft.dx,
        dy: draft.dy,
        dRot: draft.dRot,
        scaleFx: draft.scaleFx,
        scaleFy: draft.scaleFy,
        pivotX: drag.localOrigin.x,
        pivotY: drag.localOrigin.y,
      });
      renderSummary(summary);
      await refreshWorkspacePose(summary.source);
      selectAttachment(drag.att);
      setMessage(`Đã cập nhật Transform attachment "${draft.name}" từ viewport.`);
    } else if (drag.kind === "bone" && draftBoneTransform) {
      const transforms = draftBoneTransforms?.length ? draftBoneTransforms : [draftBoneTransform];
      draftBoneTransform = null;
      draftBoneTransforms = null;
      if (poseMode === "animate") {
        const prop = drag.tool === "move" ? "translate" : drag.tool;
        const rawAnim = elements.workspaceAnimation?.value || null;
        const anim = rawAnim && rawAnim !== "__new__" ? rawAnim : null;
        const frame = await invoke("preview_pose_bone_transforms", {
          input: requireInput(),
          atlas: selectedAtlas(),
          animation: anim,
          time: anim ? timelineCurrentTime : null,
          transforms: transforms.map(t => ({
            bone: t.name,
            x: t.x,
            y: t.y,
            rotation: t.rotation,
            scale_x: t.scale_x,
            scale_y: t.scale_y,
          })),
        });
        if (frame?.bones) syncSummaryBones(frame.bones);
        lastBatches = frame.batches;
        drawFrame(lastBatches);
        if (autoKeyEnabled && anim && ["rotate", "translate", "scale"].includes(prop)) {
          await saveMultipleBoneKeyframeProps(
            transforms.map(t => ({ boneState: t, props: [prop] })),
            { auto: true },
          );
          return;
        }
        if (["rotate", "translate", "scale"].includes(prop)) {
          for (const t of transforms) markDirtyBoneProp(t.name, prop);
        }
        updateTransformControls(currentBone());
        updateKeyButtonsState(currentBone());
        setMessage(
          transforms.length > 1
            ? `Đã chỉnh pose ${transforms.length} bones. Nhấn chìa khóa ở Transform để lưu keyframe.`
            : `Đã chỉnh pose "${transforms[0].name}". Nhấn chìa khóa ở Transform để lưu keyframe.`,
        );
      } else {
        const preservedNames = drag.preservedBoneNames?.length ? drag.preservedBoneNames : transforms.map(t => t.name);
        const summary = await invoke("apply_bone_transforms", {
          input: requireInput(),
          atlas: selectedAtlas(),
          transforms: transforms.map(t => ({
            bone: t.name,
            x: t.x,
            y: t.y,
            rotation: t.rotation,
            scale_x: t.scale_x,
            scale_y: t.scale_y,
          })),
        });
        renderSummary(summary);
        await renderSetupPose(summary.source);
        restoreBoneSelection(preservedNames, drag.bone.name);
        setMessage(
          transforms.length > 1
            ? `Đã cập nhật ${transforms.length} bones từ viewport.`
            : `Đã cập nhật bone "${drag.bone.name}" từ viewport.`,
        );
      }
    } else if (drag.kind === "mesh" && draftMeshVertex) {
      const vertex = draftMeshVertex;
      const summary = await invoke("apply_mesh_vertex_transform", {
        input: requireInput(),
        atlas: selectedAtlas(),
        skin: drag.mesh.skin,
        slot: drag.mesh.slot,
        attachment: drag.mesh.name,
        vertexIndex: drag.index,
        x: vertex.x,
        y: vertex.y,
      });
      draftMeshVertex = null;
      renderSummary(summary);
      await refreshWorkspacePose(summary.source);
      const mesh = summary.meshes.find(item => item.skin === drag.mesh.skin && item.slot === drag.mesh.slot && item.name === drag.mesh.name);
      if (mesh) {
        selectAttachment({ slot: mesh.slot, name: mesh.name, kind: "mesh", skin: mesh.skin });
        if (mesh.editable) setActiveTool("mesh");
      }
      setMessage(`Đã kéo vertex ${drag.index + 1} của mesh "${drag.mesh.name}".`);
    }
  } catch (error) {
    draftBoneTransform = null;
    draftBoneTransforms = null;
    draftMeshVertex = null;
    draftAttachmentTransform = null;
    let message = String(error);
    if (drag.kind === "bone") {
      try {
        await resetWorkspacePose();
      } catch (resetError) {
        message += `; không thể khôi phục viewport: ${resetError}`;
      }
    }
    setMessage(message, true);
    drawFrame(lastBatches);
  }
}

async function cancelCanvasDrag() {
  const drag = dragState;
  dragState = null;
  draftBoneTransform = null;
  draftBoneTransforms = null;
  draftMeshVertex = null;
  draftAttachmentTransform = null;
  hoveredScaleHandle = null;
  if (drag?.kind === "bone") {
    try {
      await stopLiveBonePreview();
      if (poseMode === "animate" && elements.workspaceAnimation?.value) {
        await seekTimeline(timelineCurrentTime);
      } else {
        await resetWorkspacePose();
      }
    } catch (error) {
      setMessage(String(error), true);
    }
  }
  drawFrame(lastBatches);
}

async function deleteCurrentSelection() {
  if (!editorSelection || !currentSummary?.editable) return;
  try {
    if (editorSelection.type === "bone") {
      const bone = currentBone();
      const parent = bone?.parent_index === null || bone?.parent_index === undefined
        ? null
        : currentSummary.bones[bone.parent_index];
      const summary = await invoke("edit_bone_structure", {
        input: requireInput(),
        atlas: selectedAtlas(),
        operation: "delete",
        name: editorSelection.key,
        parent: null,
        x: 0,
        y: 0,
        rotation: 0,
        length: 0,
      });
      renderSummary(summary);
      await refreshWorkspacePose(summary.source);
      selectBone(parent ? summary.bones.find(item => item.name === parent.name) : null);
      setMessage(`Đã xóa bone "${editorSelection?.key ?? bone?.name ?? ""}".`);
    } else if (editorSelection.type === "constraint") {
      const constraint = currentSummary.constraints.find(item => item.id === editorSelection.key);
      if (!constraint) return;
      const summary = await invoke("edit_constraint_structure", {
        input: requireInput(),
        atlas: selectedAtlas(),
        operation: "delete",
        kind: constraint.kind,
        name: constraint.name,
        bone: "",
        target: "",
      });
      renderSummary(summary);
      await refreshWorkspacePose(summary.source);
      editorSelection = null;
      updateEditorTools();
      setMessage(`Đã xóa constraint "${constraint.name}".`);
    } else if (editorSelection.type === "attachment") {
      const att = selectedAttachmentTarget();
      if (!att) return;
      const summary = await invoke("delete_attachment", {
        input: requireInput(),
        atlas: selectedAtlas(),
        skin: att.skin,
        slot: att.slot,
        attachment: att.name,
      });
      editorSelection = null;
      attEditMeshExpanded = false;
      renderSummary(summary);
      await refreshWorkspacePose(summary.source);
      updateEditorTools();
      setMessage(`Đã xóa attachment "${att.name}".`);
    }
  } catch (error) {
    setMessage(String(error), true);
  }
}

elements.workspaceCanvas.addEventListener("pointerdown", startCanvasDrag);
elements.workspaceCanvas.addEventListener("pointermove", moveCanvasDrag);
elements.workspaceCanvas.addEventListener("pointerup", finishCanvasDrag);
elements.workspaceCanvas.addEventListener("pointercancel", () => {
  cancelCanvasDrag();
});
elements.workspaceCanvas.addEventListener("pointerleave", () => {
  if (!dragState && (hoveredScaleHandle || elements.workspaceCanvas.style.cursor)) {
    const hadHover = hoveredScaleHandle !== null;
    hoveredScaleHandle = null;
    elements.workspaceCanvas.style.cursor = "";
    if (hadHover && currentSummary) drawFrame(lastBatches);
  }
});
elements.workspaceCanvas.addEventListener("wheel", event => {
  if (!currentSummary || !viewportTransform) return;
  event.preventDefault();
  const point = getCanvasPoint(event);
  const anchoredWorld = canvasToWorld(point);
  const fitScale = viewportTransform.scale / (viewportCamera?.zoom ?? 1);
  const zoom = Math.max(
    0.1,
    Math.min(20, (viewportCamera?.zoom ?? 1) * Math.exp(-event.deltaY * 0.001)),
  );
  const scale = fitScale * zoom;
  viewportCamera = {
    zoom,
    centerX: anchoredWorld.x - (point.x - viewportTransform.width / 2) / scale,
    centerY: anchoredWorld.y + (point.y - viewportTransform.height / 2) / scale,
  };
  drawFrame(lastBatches);
}, { passive: false });
for (const button of document.querySelectorAll(".tool-button[data-tool]")) {
  button.addEventListener("click", () => {
    const tool = button.dataset.tool;
    setActiveTool(tool !== "select" && activeTool === tool ? "select" : tool);
  });
}
function initDockedPanels() {
  const leftPanel = $("#dockedLeftPanel");
  const timelinePanel = $("#dockedTimelinePanel");
  const leftResizer = $("#leftResizer");
  const bottomResizer = $("#bottomResizer");

  const tabTree = $("#dockTabTree");
  const tabSkins = $("#dockTabSkins");
  const contentTree = $("#dockTreeContent");
  const contentSkins = $("#dockSkinsContent");
  const collapseLeftBtn = $("#collapseLeftBtn");
  const collapseTimelineBtn = $("#collapseTimelineBtn");

  const toggleTreeBtn = $("#toggleTreeBtn");
  const toggleSkinsBtn = $("#toggleSkinsBtn");
  const toggleTimelineBtn = $("#toggleTimelineBtn");

  function updateDockNavState() {
    const isLeftOpen = leftPanel && !leftPanel.classList.contains("collapsed");
    const isTreeActive = contentTree && contentTree.classList.contains("active");
    const isSkinsActive = contentSkins && contentSkins.classList.contains("active");

    if (toggleTreeBtn) {
      toggleTreeBtn.classList.toggle("active", Boolean(isLeftOpen && isTreeActive));
    }
    if (toggleSkinsBtn) {
      toggleSkinsBtn.classList.toggle("active", Boolean(isLeftOpen && isSkinsActive));
    }

    const isAnimate = poseMode === "animate";
    const isTimelineOpen = isAnimate && timelinePanel && !timelinePanel.classList.contains("collapsed");
    if (toggleTimelineBtn) {
      toggleTimelineBtn.classList.toggle("active", Boolean(isTimelineOpen));
    }
  }

  function setDockTab(tab) {
    if (!leftPanel || !contentTree || !contentSkins) return;
    const isTree = tab === "tree";
    tabTree?.classList.toggle("active", isTree);
    tabSkins?.classList.toggle("active", !isTree);
    contentTree.classList.toggle("active", isTree);
    contentSkins.classList.toggle("active", !isTree);
    leftPanel.classList.remove("collapsed");
    leftResizer?.classList.remove("collapsed");
    updateDockNavState();
    resizeWorkspaceCanvas();
  }

  tabTree?.addEventListener("click", () => setDockTab("tree"));
  tabSkins?.addEventListener("click", () => setDockTab("skins"));

  collapseLeftBtn?.addEventListener("click", () => {
    leftPanel?.classList.add("collapsed");
    leftResizer?.classList.add("collapsed");
    updateDockNavState();
    resizeWorkspaceCanvas();
  });

  collapseTimelineBtn?.addEventListener("click", () => {
    timelinePanel?.classList.add("collapsed");
    bottomResizer?.classList.add("collapsed");
    updateDockNavState();
    resizeWorkspaceCanvas();
  });

  toggleTreeBtn?.addEventListener("click", () => {
    const isLeftOpen = leftPanel && !leftPanel.classList.contains("collapsed");
    const isTreeActive = contentTree && contentTree.classList.contains("active");
    if (isLeftOpen && isTreeActive) {
      leftPanel?.classList.add("collapsed");
      leftResizer?.classList.add("collapsed");
    } else {
      setDockTab("tree");
    }
    updateDockNavState();
    resizeWorkspaceCanvas();
  });

  toggleSkinsBtn?.addEventListener("click", () => {
    const isLeftOpen = leftPanel && !leftPanel.classList.contains("collapsed");
    const isSkinsActive = contentSkins && contentSkins.classList.contains("active");
    if (isLeftOpen && isSkinsActive) {
      leftPanel?.classList.add("collapsed");
      leftResizer?.classList.add("collapsed");
    } else {
      setDockTab("skins");
    }
    updateDockNavState();
    resizeWorkspaceCanvas();
  });

  toggleTimelineBtn?.addEventListener("click", () => {
    if (!timelinePanel || poseMode !== "animate") return;
    const isTimelineOpen = !timelinePanel.classList.contains("collapsed");
    timelinePanel.classList.toggle("collapsed", isTimelineOpen);
    bottomResizer?.classList.toggle("collapsed", isTimelineOpen);
    updateDockNavState();
    resizeWorkspaceCanvas();
  });

  // Resizing state
  let isResizingLeft = false;
  let startX = 0;
  let startWidth = 0;

  leftResizer?.addEventListener("pointerdown", event => {
    isResizingLeft = true;
    startX = event.clientX;
    startWidth = leftPanel?.getBoundingClientRect().width || 300;
    leftResizer.setPointerCapture?.(event.pointerId);
    document.body.classList.add("resizing-v");
    leftResizer.classList.add("resizing");
    event.preventDefault();
  });

  let isResizingBottom = false;
  let startY = 0;
  let startHeight = 0;

  bottomResizer?.addEventListener("pointerdown", event => {
    isResizingBottom = true;
    startY = event.clientY;
    startHeight = timelinePanel?.getBoundingClientRect().height || 220;
    bottomResizer.setPointerCapture?.(event.pointerId);
    document.body.classList.add("resizing-h");
    bottomResizer.classList.add("resizing");
    event.preventDefault();
  });

  document.addEventListener("pointermove", event => {
    if (isResizingLeft && leftPanel) {
      const dx = event.clientX - startX;
      const minW = 200;
      const maxW = Math.max(minW, window.innerWidth - 320);
      const newWidth = Math.max(minW, Math.min(maxW, startWidth - dx));
      leftPanel.style.width = `${newWidth}px`;
      resizeWorkspaceCanvas();
    }
    if (isResizingBottom && timelinePanel) {
      const dy = event.clientY - startY;
      const minH = 90;
      const maxH = Math.max(minH, window.innerHeight - 200);
      const newHeight = Math.max(minH, Math.min(maxH, startHeight - dy));
      timelinePanel.style.height = `${newHeight}px`;
      resizeWorkspaceCanvas();
    }
  });

  const stopResize = () => {
    if (isResizingLeft) {
      isResizingLeft = false;
      document.body.classList.remove("resizing-v");
      leftResizer?.classList.remove("resizing");
      resizeWorkspaceCanvas();
    }
    if (isResizingBottom) {
      isResizingBottom = false;
      document.body.classList.remove("resizing-h");
      bottomResizer?.classList.remove("resizing");
      resizeWorkspaceCanvas();
    }
  };

  document.addEventListener("pointerup", stopResize);
  document.addEventListener("pointercancel", stopResize);

  syncDockNavState = updateDockNavState;
  setDockTabFn = setDockTab;
  updateDockNavState();
}

initDockedPanels();

async function handleUndo() {
  if (!currentSummary?.can_undo) return;
  try {
    const summary = await invoke("undo_spine", {
      input: requireInput(),
      atlas: selectedAtlas(),
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    setMessage("Đã hoàn tác (Undo).");
  } catch (error) {
    setMessage(String(error), true);
  }
}

async function handleRedo() {
  if (!currentSummary?.can_redo) return;
  try {
    const summary = await invoke("redo_spine", {
      input: requireInput(),
      atlas: selectedAtlas(),
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    setMessage("Đã làm lại (Redo).");
  } catch (error) {
    setMessage(String(error), true);
  }
}

$("#undoBtn").addEventListener("click", handleUndo);
$("#redoBtn").addEventListener("click", handleRedo);

window.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const lower = event.key.toLowerCase();
    if (lower === "i") {
      event.preventDefault();
      openImportModal();
      return;
    }
    if (lower === "e") {
      event.preventDefault();
      openExportModal();
      return;
    }
  }
  const anyModalOpen = !$("#boneCreateModal")?.classList.contains("hidden")
    || !$("#inspectorActionModal")?.classList.contains("hidden")
    || !$("#importDataModal")?.classList.contains("hidden")
    || !$("#exportModal")?.classList.contains("hidden");
  if (anyModalOpen || ["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    if (event.key === "z" || event.key === "Z") {
      if (event.shiftKey) {
        event.preventDefault();
        handleRedo();
      } else {
        event.preventDefault();
        handleUndo();
      }
    } else if (event.key === "y" || event.key === "Y") {
      event.preventDefault();
      handleRedo();
    }
  }
});
for (const button of document.querySelectorAll("[data-transform-tool]")) {
  button.addEventListener("click", () => {
    const tool = button.dataset.transformTool;
    setActiveTool(activeTool === tool ? "select" : tool);
  });
}
for (const input of document.querySelectorAll("[data-transform-field]")) {
  input.addEventListener("change", applyTransformFields);
}
for (const button of document.querySelectorAll("[data-key-prop]")) {
  button.addEventListener("click", () => saveBoneKeyframe(button.dataset.keyProp));
}
for (const dot of document.querySelectorAll(".opt-dot")) {
  dot.addEventListener("click", () => {
    const group = dot.dataset.optGroup;
    const key = dot.dataset.optKey;
    if (!workspaceOptions[group]) return;
    workspaceOptions[group][key] = !workspaceOptions[group][key];
    syncWorkspaceOptionDots();
    drawFrame(lastBatches);
  });
}
$("#autoMeshBtn")?.addEventListener("click", runAutoMeshForSelection);
$("#deleteMeshBtn")?.addEventListener("click", removeMeshFromSelection);
document.addEventListener("pointerdown", event => {
  const menu = $("#inspBoneNewMenu");
  if (!menu || menu.classList.contains("hidden")) return;
  if (!event.target.closest("#inspBoneNewMenu, #inspBoneNewBtn")) {
    menu.classList.add("hidden");
    $("#inspBoneNewBtn")?.classList.remove("open");
    $("#inspBoneNewBtn")?.setAttribute("aria-expanded", "false");
  }
});
$("#poseModeToggle")?.addEventListener("click", () => {
  setPoseMode(poseMode === "animate" ? "setup" : "animate");
});
$("#deleteKeyframeBtn")?.addEventListener("click", deleteSelectedKeyframe);
$("#timelineRuler").addEventListener("pointerdown", scrubTimelineStart);
$(".layer-timeline")?.addEventListener("scroll", () => {
  if (!currentSummary || poseMode !== "animate" || timelineScrollRaf) return;
  timelineScrollRaf = requestAnimationFrame(() => {
    timelineScrollRaf = 0;
    const metrics = timelineMetrics();
    renderVisibleRulerAndGuides(metrics);
  });
}, { passive: true });
if ($(".layer-timeline") && typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => {
    if (poseMode === "animate" && currentSummary) {
      lastTimelineRulerWindow = null;
      renderVisibleRulerAndGuides(timelineMetrics(), true);
    }
  }).observe($(".layer-timeline"));
}
$(".layer-timeline")?.addEventListener("wheel", event => {
  if (!currentSummary || poseMode !== "animate") return;
  const layerEl = event.currentTarget;
  if (event.shiftKey) {
    event.preventDefault();
    layerEl.scrollLeft += event.deltaY;
    renderVisibleRulerAndGuides(timelineMetrics());
    return;
  }
  const overLabel = event.target.closest(".layer-name-heading, .timeline-group-label, .timeline-layer-label");
  if (overLabel && !event.ctrlKey) {
    return;
  }
  event.preventDefault();
  const factor = event.deltaY < 0 ? 1.16 : 1 / 1.16;
  const oldPx = timelinePxPerFrame;
  const nextPx = Math.max(
    TIMELINE_MIN_PX_PER_FRAME,
    Math.min(TIMELINE_MAX_PX_PER_FRAME, Math.round(oldPx * factor * 100) / 100),
  );
  if (Math.abs(nextPx - oldPx) < 0.01) return;

  const layerRect = layerEl.getBoundingClientRect();
  const sidebarW = $(".layer-name-heading")?.getBoundingClientRect().width || 205;
  const viewTrackX = Math.max(0, event.clientX - layerRect.left - sidebarW);
  const rulerX = viewTrackX + layerEl.scrollLeft;
  const anchorFrame = Math.max(0, (rulerX - TIMELINE_PAD_LEFT) / oldPx);

  timelinePxPerFrame = nextPx;
  lastTimelineRulerWindow = null;
  const anim = elements.workspaceAnimation?.value ?? "";
  const metrics = timelineMetrics(anim);
  const newScrollLeft = Math.max(0, TIMELINE_PAD_LEFT + anchorFrame * nextPx - viewTrackX);
  renderWorkspaceTimeline(anim);
  layerEl.scrollLeft = newScrollLeft;
  renderVisibleRulerAndGuides(timelineMetrics(anim), true);
}, { passive: false });
document.addEventListener("pointermove", event => {
  if (keyDragState) {
    const { track, startClientX } = keyDragState;
    const { fps, totalFrames } = timelineMetrics();
    const cursorFrame = timelineClientXToFrame(track, event.clientX);
    if (Math.abs(event.clientX - startClientX) >= 3) {
      keyDragState.moved = true;
    }
    if (keyDragState.moved) {
      const deltaFrames = Math.max(-keyDragState.minOrigFrame, cursorFrame - keyDragState.anchorOrigFrame);
      keyDragState.deltaFrames = deltaFrames;
      let maxTargetFrame = totalFrames;
      const seenEls = new Set();
      for (const item of keyDragState.movingItems) {
        const targetFrame = Math.max(0, item.origFrame + deltaFrames);
        if (targetFrame > maxTargetFrame) maxTargetFrame = targetFrame;
        for (const el of item.els) {
          if (!seenEls.has(el)) {
            seenEls.add(el);
            el.style.left = timelineFrameLeftCss(targetFrame);
          }
        }
      }
      if (maxTargetFrame + 16 > timelineDisplayHorizonFrames) {
        timelineDisplayHorizonFrames = maxTargetFrame + 30;
        renderVisibleRulerAndGuides(timelineMetrics(), true);
      }
      const targetAnchorFrame = Math.max(0, keyDragState.anchorOrigFrame + deltaFrames);
      $("#timelineTime").textContent = keyDragState.movingItems.length > 1
        ? `Dời ${keyDragState.movingItems.length} keys (${deltaFrames >= 0 ? "+" : ""}${deltaFrames}f → F${targetAnchorFrame})`
        : `Frame ${targetAnchorFrame} / ${totalFrames}`;
    }
    return;
  }
  if (timelineMarqueeState) {
    const m = timelineMarqueeState;
    if (!m.active && Math.hypot(event.clientX - m.startClientX, event.clientY - m.startClientY) >= 4) {
      m.active = true;
      const box = document.createElement("div");
      box.className = "timeline-marquee-box";
      m.container.append(box);
      m.boxEl = box;
    }
    if (m.active && m.boxEl && m.container) {
      const cRect = m.container.getBoundingClientRect();
      const minX = Math.max(cRect.left, Math.min(m.startClientX, event.clientX));
      const maxX = Math.min(cRect.right, Math.max(m.startClientX, event.clientX));
      const minY = Math.max(cRect.top, Math.min(m.startClientY, event.clientY));
      const maxY = Math.min(cRect.bottom, Math.max(m.startClientY, event.clientY));
      m.boxEl.style.left = `${minX - cRect.left + m.container.scrollLeft}px`;
      m.boxEl.style.top = `${minY - cRect.top + m.container.scrollTop}px`;
      m.boxEl.style.width = `${Math.max(1, maxX - minX)}px`;
      m.boxEl.style.height = `${Math.max(1, maxY - minY)}px`;

      const picked = [];
      for (const el of m.container.querySelectorAll(".timeline-key")) {
        const kRect = el.getBoundingClientRect();
        if (kRect.right < minX || kRect.left > maxX || kRect.bottom < minY || kRect.top > maxY) continue;
        if (el._groupEntries) {
          for (const g of el._groupEntries) {
            picked.push({ timeline: g.timeline, frame: g.frame, index: g.index, time: g.time });
          }
        } else if (el._kfEntry) {
          picked.push(el._kfEntry);
        }
      }
      setSelectedKeyframes([...m.initialItems, ...picked], { seek: false, syncInspector: true });
    }
    return;
  }
  scrubTimelineMove(event);
});
async function finishKeyDrag(event) {
  if (!keyDragState) return;
  const drag = keyDragState;
  keyDragState = null;
  try { drag.keyEl.releasePointerCapture?.(event.pointerId); } catch (_) {}
  const animation = drag.movingItems[0]?.timeline.animation ?? elements.workspaceAnimation.value;
  if (drag.moved && drag.deltaFrames !== 0) {
    try {
      const { fps } = timelineMetrics(animation);
      const moves = drag.movingItems.map(item => {
        const targetFrame = Math.max(0, item.origFrame + drag.deltaFrames);
        return {
          path: item.timeline.path,
          frame_index: item.index,
          new_time: Math.round((targetFrame / fps) * 10000) / 10000,
        };
      });
      const res = await invoke("move_keyframes", {
        input: requireInput(),
        atlas: selectedAtlas(),
        animation,
        moves,
      });
      renderSummary(res.summary);
      const timelineByPathKey = new Map(
        res.summary.timelines
          .filter(tl => tl.animation === animation)
          .map(tl => [tl.path.join("\u0000"), tl]),
      );
      const nextSelected = [];
      for (const moved of res.moved ?? []) {
        const tl = timelineByPathKey.get((moved.path ?? []).join("\u0000"));
        if (!tl || moved.frame_index < 0 || moved.frame_index >= tl.keyframe_count) continue;
        const f = tl.frames[moved.frame_index];
        const t = typeof f?.time === "number" ? f.time : moved.time;
        nextSelected.push({ timeline: tl, frame: f, index: moved.frame_index, time: t });
      }
      setSelectedKeyframes(nextSelected, { seek: false, syncInspector: true });
      const targetAnchorFrame = Math.max(0, drag.anchorOrigFrame + drag.deltaFrames);
      await seekTimeline(targetAnchorFrame / fps);
      setMessage(
        moves.length > 1
          ? `Đã dời ${moves.length} keyframes tới Frame ${targetAnchorFrame}.`
          : `Đã dời keyframe tới Frame ${targetAnchorFrame}.`,
      );
    } catch (error) {
      setMessage(String(error), true);
      renderWorkspaceTimeline(animation);
    }
  } else {
    if (drag.moved) {
      renderWorkspaceTimeline(animation);
    }
    setSelectedKeyframes(drag.ownItems, { seek: true, syncInspector: true });
  }
}
function finishTimelineMarquee(event, cancelled = false) {
  if (!timelineMarqueeState) return;
  const marquee = timelineMarqueeState;
  timelineMarqueeState = null;
  try { marquee.track.releasePointerCapture?.(event.pointerId); } catch (_) {}
  marquee.boxEl?.remove();
  if (cancelled) {
    if (marquee.active) {
      setSelectedKeyframes(marquee.initialItems, { seek: false, syncInspector: true });
    }
    return;
  }
  if (!marquee.active) {
    if (!marquee.additive && selectedKeyframes.length > 0) {
      setSelectedKeyframes([], { seek: false, syncInspector: true });
    }
    scrubToTrackClientX(marquee.track, event.clientX);
  }
}
document.addEventListener("pointerup", event => {
  if (keyDragState) {
    finishKeyDrag(event);
  }
  if (timelineMarqueeState) {
    finishTimelineMarquee(event, false);
  }
  timelineScrubbing = false;
  timelineScrubTrack = null;
});
document.addEventListener("pointercancel", event => {
  if (keyDragState) {
    const drag = keyDragState;
    keyDragState = null;
    try { drag.keyEl.releasePointerCapture?.(event.pointerId); } catch (_) {}
    renderWorkspaceTimeline(drag.movingItems[0]?.timeline.animation ?? elements.workspaceAnimation.value);
  }
  if (timelineMarqueeState) {
    finishTimelineMarquee(event, true);
  }
  timelineScrubbing = false;
  timelineScrubTrack = null;
});
document.addEventListener("keydown", event => {
  const boneModalOpen = !$("#boneCreateModal")?.classList.contains("hidden");
  const inspModalOpen = !$("#inspectorActionModal")?.classList.contains("hidden");
  const importModalOpen = !$("#importDataModal")?.classList.contains("hidden");
  const exportModalOpen = !$("#exportModal")?.classList.contains("hidden");
  if (importModalOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeImportModal();
    } else if (event.key === "Enter" && event.target?.id === "importFolderInput") {
      event.preventDefault();
      importFolderAssets($("#importFolderInput")?.value).catch(() => {});
    }
    return;
  }
  if (exportModalOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeExportModal();
    }
    return;
  }
  if (boneModalOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      cancelBoneCreate();
    } else if (event.key === "Enter") {
      event.preventDefault();
      confirmBoneCreate();
    }
    return;
  }
  if (inspModalOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeInspectorModal();
    } else if (event.key === "Enter" && event.target?.tagName !== "SELECT") {
      event.preventDefault();
      inspectorModalHandler?.();
    }
    return;
  }
  if (event.key === "Escape") {
    closeHeaderPopovers();
    if (dragState) {
      cancelCanvasDrag();
      return;
    }
    if (activeTool !== "select") {
      setActiveTool("select");
      setMessage("Đã chuyển về chế độ Chọn.");
      return;
    }
  }
  if ((event.key === "ArrowRight" || event.key === "ArrowLeft")
      && poseMode === "animate"
      && currentSummary
      && !previewing
      && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    const metrics = timelineMetrics();
    const step = event.shiftKey ? 5 : 1;
    const curFrame = Math.max(0, Math.round(timelineCurrentTime * metrics.fps));
    const nextFrame = Math.max(0, curFrame + (event.key === "ArrowRight" ? step : -step));
    seekTimeline(nextFrame / metrics.fps).then(() => {
      ensurePlayheadVisibleInTimeline(timelineMetrics());
    });
    return;
  }
  if ((event.key === "k" || event.key === "K")
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
      && poseMode === "animate"
      && currentSummary?.editable
      && !previewing
      && selectedBoneNames.size > 0
      && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    const curFrame = Math.max(0, Math.round(timelineCurrentTime * timelineMetrics().fps));
    createKeyframesAtFrameForTrack(curFrame, null);
    return;
  }
  if ((event.key === "Delete" || event.key === "Backspace")
      && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
    const canDeleteSelection = Boolean(
      currentSummary?.editable
      && !previewing
      && (editorSelection?.type === "constraint"
        || editorSelection?.type === "attachment"
        || (editorSelection?.type === "bone" && selectedBoneNames.size === 1)),
    );
    if ((lastInteractionScope === "timeline" || !canDeleteSelection) && !$("#deleteKeyframeBtn")?.disabled) {
      event.preventDefault();
      deleteSelectedKeyframe();
      return;
    }
    if (canDeleteSelection) {
      event.preventDefault();
      deleteCurrentSelection();
    }
  }
});

$("#workspaceAutoKey")?.addEventListener("click", () => {
  autoKeyEnabled = !autoKeyEnabled;
  updateAutoKeyUi();
  setMessage(
    autoKeyEnabled
      ? "Auto Key đã BẬT: chỉnh sửa bone trong Animate mode sẽ tự động lưu keyframe."
      : "Auto Key đã TẮT.",
  );
});
$("#previewFps").addEventListener("input", () => {
  const anim = elements.workspaceAnimation.value;
  renderWorkspaceTimeline(anim);
  updateTimelineReadout();
});
elements.workspaceAnimation.addEventListener("change", () => {
  if (elements.workspaceAnimation.value === "__new__") {
    elements.workspaceAnimation.value = lastSelectedAnimation || "";
    openAnimationCreateModal();
    return;
  }
  lastSelectedAnimation = elements.workspaceAnimation.value;
  refreshAnimationTimelines(!previewing);
});
$("#constraintProperty").addEventListener("change", updateConstraintEditor);
$("#timelineSelect").addEventListener("change", updateKeyframeEditor);
$("#keyframeIndex").addEventListener("input", updateKeyframeEditor);
$("#keyframeProperty").addEventListener("change", updateKeyframeEditor);

$("#applySlotEdit").addEventListener("click", async () => {
  try {
    const slotKey = editorSelection?.type === "slot" ? editorSelection.key : selectedSlotName;
    if (!slotKey) throw new Error("Chọn slot cần chỉnh.");
    const rgb = hexToRgb($("#slotColor").value);
    const alpha = Number($("#slotAlpha").value);
    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
      throw new Error("Alpha phải nằm trong khoảng 0–1.");
    }
    const summary = await invoke("apply_slot_edit", {
      input: requireInput(),
      atlas: selectedAtlas(),
      slot: slotKey,
      color: [...rgb, alpha],
      attachment: $("#slotAttachment").value || null,
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    setMessage("Đã áp dụng thay đổi slot.");
  } catch (error) {
    setMessage(String(error), true);
  }
});

$("#applyConstraintEdit").addEventListener("click", async () => {
  try {
    const constraint = selectedConstraint();
    if (!constraint) throw new Error("Chọn constraint cần chỉnh.");
    const summary = await invoke("apply_constraint_edit", {
      input: requireInput(),
      atlas: selectedAtlas(),
      kind: constraint.kind,
      name: constraint.name,
      property: $("#constraintProperty").value,
      value: $("#constraintValue").value,
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    setMessage("Đã cập nhật constraint trong skeleton JSON.");
  } catch (error) {
    setMessage(String(error), true);
  }
});

$("#applyMeshEdit").addEventListener("click", async () => {
  try {
    const attTarget = selectedAttachmentTarget();
    const mesh = attTarget?.meshInfo ?? null;
    if (!attTarget || !mesh?.editable) {
      throw new Error("Chỉ áp dụng chỉnh sửa mesh khi đang chọn một unweighted mesh attachment.");
    }
    const componentIndex = Number($("#meshComponent").value);
    const value = Number($("#meshValue").value);
    if (!Number.isInteger(componentIndex) || componentIndex < 0 || componentIndex >= mesh.vertex_count * 2) {
      throw new Error("Component index nằm ngoài phạm vi mesh.");
    }
    if (!Number.isFinite(value)) throw new Error("Giá trị vertex phải là số hữu hạn.");
    const summary = await invoke("apply_mesh_vertex_edit", {
      input: requireInput(),
      atlas: selectedAtlas(),
      skin: mesh.skin,
      slot: mesh.slot,
      attachment: mesh.name,
      componentIndex,
      value,
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectAttachment({ slot: attTarget.slot, name: attTarget.name, kind: "mesh", skin: attTarget.skin });
    setMessage("Đã cập nhật mesh vertex.");
  } catch (error) {
    setMessage(String(error), true);
  }
});

$("#applyKeyframeEdit").addEventListener("click", async () => {
  try {
    const timeline = selectedTimeline();
    const frameIndex = Number($("#keyframeIndex").value);
    const prop = $("#keyframeProperty").value;
    const rawValue = $("#keyframeValue").value;
    const preservedBones = [...selectedBoneNames];
    const preservedPrimary = editorSelection?.type === "bone" ? editorSelection.key : preservedBones.at(-1) ?? null;

    let targets = selectedKeyframes.filter(
      it => it.timeline && Number.isInteger(it.index) && it.index >= 0 && it.index < it.timeline.keyframe_count
        && (it.frame && Object.prototype.hasOwnProperty.call(it.frame, prop) || prop === "time" || prop === "curve" || it.timeline.id === timeline?.id),
    );
    if (targets.length === 0) {
      if (!timeline) throw new Error("Chọn timeline cần chỉnh.");
      if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= timeline.keyframe_count) {
        throw new Error("Frame index nằm ngoài timeline.");
      }
      targets = [{ timeline, index: frameIndex }];
    }

    let lastSummary = null;
    for (const target of targets) {
      lastSummary = await invoke("apply_keyframe_edit", {
        input: requireInput(),
        atlas: selectedAtlas(),
        animation: target.timeline.animation,
        path: target.timeline.path,
        frameIndex: target.index,
        property: prop,
        value: rawValue,
      });
    }
    if (lastSummary) {
      renderSummary(lastSummary);
      if (preservedBones.length) {
        restoreBoneSelection(preservedBones, preservedPrimary);
      }
      await refreshWorkspacePose(lastSummary.source);
      setMessage(
        targets.length > 1
          ? `Đã cập nhật ${targets.length} keyframes trong animation.`
          : "Đã cập nhật keyframe/curve trong animation.",
      );
    }
  } catch (error) {
    setMessage(String(error), true);
  }
});

elements.previewToggle.addEventListener("click", async () => {
  if (previewing) {
    const stoppedTime = timelineCurrentTime;
    stopPreview();
    timelineCurrentTime = stoppedTime;
    updateTimelineReadout();
    try {
      await seekTimeline(stoppedTime);
    } catch (error) {
      setMessage(String(error), true);
    }
    return;
  }
  const gen = ++previewGeneration;
  try {
    if (poseMode !== "animate") {
      await setPoseMode("animate", false);
    }
    const animation = elements.workspaceAnimation.value;
    const loop = $("#workspaceLoop").checked;
    const timelines = currentSummary?.timelines.filter(item => item.animation === animation) ?? [];
    const { lastKeyTime } = lastKeyframeInfo(animation, timelines);
    if (lastKeyTime <= 0.0005) {
      await seekTimeline(0);
      setMessage("Animation chỉ có keyframe tại Frame 0 hoặc chưa có keyframe.");
      return;
    }
    const startTime = timelineCurrentTime >= lastKeyTime - 0.0005 ? 0 : timelineCurrentTime;
    setTimelineTime(startTime);
    const frame = await invoke("start_preview", {
      input: requireInput(),
      atlas: selectedAtlas(),
      animation,
      looping: loop,
      startTime,
    });
    if (gen !== previewGeneration) return;
    await loadPreviewTextures(frame.textures);
    if (gen !== previewGeneration) return;
    if (frame.bones) syncSummaryBones(frame.bones);
    previewing = true;
    drawFrame(frame.batches);
    updateEditorTools();
    lastPreviewTick = 0;
    elements.previewToggle.textContent = "Dừng";
    elements.workspacePlay.textContent = "Dừng";
    animationFrame = requestAnimationFrame(previewTick);
    setMessage("Đang phát animation.");
  } catch (error) {
    stopPreview();
    setMessage(String(error), true);
  }
});

function resizeWorkspaceCanvas() {
  const rect = elements.workspaceCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(rect.width * scale);
  const height = Math.round(rect.height * scale);
  if (elements.workspaceCanvas.width === width && elements.workspaceCanvas.height === height) return;
  elements.workspaceCanvas.width = width;
  elements.workspaceCanvas.height = height;
  window.spineGpuRenderer?.resize(width, height);
  drawFrame(lastBatches);
}

async function initViewportGpuRenderer(mode = window.spineGpuRenderer?.modePreference || "auto") {
  const badge = $("#rendererActiveBadge");
  const select = $("#rendererModeSelect");
  if (!window.spineGpuRenderer) {
    if (badge) badge.textContent = "2D";
    return;
  }
  if (select && select.value !== mode) select.value = mode;
  const result = await window.spineGpuRenderer.init(mode);
  const labelMap = { webgpu: "WebGPU", webgl2: "WebGL2", webgl: "WebGL", "2d": "2D" };
  if (badge) badge.textContent = labelMap[result.activeBackend] ?? "2D";
  window.spineGpuRenderer.resize(elements.workspaceCanvas.width, elements.workspaceCanvas.height);
  if (previewTextures.length) window.spineGpuRenderer.setTextures(previewTextures);
  drawFrame(lastBatches);
  if (result.warning && (mode === "webgpu" || mode === "webgl")) {
    setMessage(result.warning);
  }
}

$("#rendererModeSelect")?.addEventListener("change", event => {
  initViewportGpuRenderer(event.target.value);
});

new ResizeObserver(resizeWorkspaceCanvas).observe(elements.workspaceCanvas);
window.addEventListener("resize", resizeWorkspaceCanvas);
resizeWorkspaceCanvas();
updateAutoKeyUi();
updateEditorTools();
updatePoseModeUi();
initViewportGpuRenderer();

invoke("default_export_dir")
  .then(path => {
    defaultOutputDir = path;
    if ($("#exportOutputFolder") && !$("#exportOutputFolder").value.trim()) {
      $("#exportOutputFolder").value = path;
    }
  })
  .catch(error => setMessage(`Không lấy được thư mục output mặc định: ${error}`, true));

drawEmptyPreview();

// Canvas contextmenu prevention
elements.workspaceCanvas.addEventListener("contextmenu", event => {
  event.preventDefault();
});

// Protection: disable text selection/copy and right click outside Spine Workspace
document.addEventListener("contextmenu", event => {
  if (!event.target.closest("#workspaceCanvas, .viewport-stage")) {
    event.preventDefault();
  }
});
document.addEventListener("copy", event => {
  if (!event.target.closest("input, textarea")) {
    event.preventDefault();
  }
});
document.addEventListener("selectstart", event => {
  if (!event.target.closest("input, textarea")) {
    event.preventDefault();
  }
});

// Wire up skin batch action buttons
$("#applyAllSkinsBtn")?.addEventListener("click", async () => {
  if (!currentSummary) return;
  for (const s of currentSummary.skins) {
    activeSkinNames.add(s.name);
  }
  document.querySelectorAll(".skin-checkbox").forEach(cb => cb.checked = true);
  document.querySelectorAll(".skin-tab-item").forEach(item => item.classList.add("active-applied"));
  await applyActiveSkins();
});

$("#clearAllSkinsBtn")?.addEventListener("click", async () => {
  activeSkinNames.clear();
  document.querySelectorAll(".skin-checkbox").forEach(cb => cb.checked = false);
  document.querySelectorAll(".skin-tab-item").forEach(item => item.classList.remove("active-applied"));
  await applyActiveSkins();
});

// Bone-create modal & Inspector action modal
$("#boneCreateOkBtn")?.addEventListener("click", confirmBoneCreate);
$("#boneCreateCancelBtn")?.addEventListener("click", cancelBoneCreate);
$("#boneCreateModal")?.addEventListener("click", event => {
  if (event.target === $("#boneCreateModal")) cancelBoneCreate();
});
$("#inspectorModalOkBtn")?.addEventListener("click", () => {
  inspectorModalHandler?.();
});
$("#inspectorModalCancelBtn")?.addEventListener("click", closeInspectorModal);
$("#inspectorActionModal")?.addEventListener("click", event => {
  if (event.target === $("#inspectorActionModal")) closeInspectorModal();
});

async function applyAttachmentInspectorUpdate(patch, nextName = null) {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) return null;
  const summary = await invoke("update_attachment_properties", {
    input: requireInput(),
    atlas: selectedAtlas(),
    skin: att.skin,
    slot: att.slot,
    attachment: att.name,
    ...patch,
  });
  renderSummary(summary);
  await refreshWorkspacePose(summary.source);
  const targetName = nextName ?? att.name;
  const updated = findAttachmentDetail(att.skin, att.slot, targetName);
  selectAttachment({ slot: att.slot, name: targetName, kind: updated?.kind ?? att.kind, skin: att.skin });
  return summary;
}

// Attachment Inspector listeners
$("#inspAttDupBtn")?.addEventListener("click", async () => {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) return;
  try {
    const beforeNames = new Set(
      (currentSummary.attachment_details ?? [])
        .filter(a => a.skin === att.skin && a.slot === att.slot)
        .map(a => a.name),
    );
    const summary = await invoke("duplicate_attachment", {
      input: requireInput(),
      atlas: selectedAtlas(),
      skin: att.skin,
      slot: att.slot,
      attachment: att.name,
    });
    const duplicated = (summary.attachment_details ?? []).find(
      a => a.skin === att.skin && a.slot === att.slot && !beforeNames.has(a.name),
    );
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectAttachment({
      slot: att.slot,
      name: duplicated?.name ?? att.name,
      kind: duplicated?.kind ?? att.kind,
      skin: att.skin,
    });
    setMessage(`Đã nhân bản attachment "${att.name}" thành "${duplicated?.name ?? att.name}".`);
  } catch (error) {
    setMessage(String(error), true);
  }
});

$("#inspAttRenameBtn")?.addEventListener("click", () => {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) return;
  openInspectorModal({
    title: `Enter a new name for "${att.name}":`,
    fields: [{ id: "inspAttNewName", type: "text", value: att.name }],
    onConfirm: async () => {
      const nextName = $("#inspAttNewName")?.value?.trim();
      if (!nextName) {
        setMessage("Tên attachment không được để trống.", true);
        $("#inspAttNewName")?.focus();
        return;
      }
      try {
        await applyAttachmentInspectorUpdate({ newName: nextName }, nextName);
        closeInspectorModal();
        setMessage(`Đã đổi tên attachment thành "${nextName}".`);
      } catch (error) {
        setMessage(String(error), true);
      }
    },
  });
});

$("#inspAttDeleteBtn")?.addEventListener("click", deleteCurrentSelection);

$("#inspAttPath")?.addEventListener("change", async () => {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) return;
  try {
    const raw = $("#inspAttPath").value.trim();
    await applyAttachmentInspectorUpdate({ path: raw || null, clearPath: !raw });
    setMessage(`Đã cập nhật Image path cho "${att.name}".`);
  } catch (error) {
    setMessage(String(error), true);
    updateInspectorPanel();
  }
});

$("#inspAttOptSelect")?.addEventListener("change", () => {
  workspaceOptions.images.selectable = Boolean($("#inspAttOptSelect").checked);
  syncWorkspaceOptionDots();
  drawFrame(lastBatches);
});

$("#inspAttOptName")?.addEventListener("change", () => {
  workspaceOptions.images.showName = Boolean($("#inspAttOptName").checked);
  syncWorkspaceOptionDots();
  drawFrame(lastBatches);
});

$("#inspAttOptExport")?.addEventListener("change", async () => {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) return;
  try {
    await applyAttachmentInspectorUpdate({ export: Boolean($("#inspAttOptExport").checked) });
    setMessage(`Đã cập nhật tùy chọn Export cho "${att.name}".`);
  } catch (error) {
    setMessage(String(error), true);
    updateInspectorPanel();
  }
});

$("#inspAttOptMesh")?.addEventListener("change", async () => {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) {
    updateInspectorPanel();
    return;
  }
  const wantMesh = Boolean($("#inspAttOptMesh").checked);
  if (wantMesh) {
    if (att.kind === "region") {
      await runAutoMeshForSelection();
    } else {
      updateInspectorPanel();
    }
  } else if (att.kind === "mesh" || att.kind === "linkedmesh") {
    await removeMeshFromSelection();
  }
});

let attColorInputTimer = null;
async function handleAttachmentColorChange() {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) return;
  const alpha = Number($("#inspAttAlpha").value);
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    setMessage("Alpha phải nằm trong khoảng 0–1.", true);
    updateInspectorPanel();
    return;
  }
  try {
    const rgba = inputsToRgbaHex($("#inspAttColor").value, alpha);
    await applyAttachmentInspectorUpdate({ color: rgba, clearColor: rgba === "ffffffff" });
    setMessage(`Đã cập nhật màu cho "${att.name}".`);
  } catch (error) {
    setMessage(String(error), true);
    updateInspectorPanel();
  }
}
$("#inspAttColor")?.addEventListener("change", () => {
  clearTimeout(attColorInputTimer);
  handleAttachmentColorChange();
});
$("#inspAttColor")?.addEventListener("input", () => {
  clearTimeout(attColorInputTimer);
  attColorInputTimer = setTimeout(() => { handleAttachmentColorChange(); }, 80);
});
$("#inspAttAlpha")?.addEventListener("change", handleAttachmentColorChange);

$("#inspAttEditMeshBtn")?.addEventListener("click", () => {
  const att = selectedAttachmentTarget();
  if (!att) return;
  attEditMeshExpanded = !attEditMeshExpanded;
  if (!attEditMeshExpanded && activeTool === "mesh") {
    setActiveTool("select");
  } else {
    updateInspectorPanel();
  }
});

$("#inspMeshVertToolBtn")?.addEventListener("click", () => {
  setActiveTool(activeTool === "mesh" ? "select" : "mesh");
});

$("#inspAttResetBtn")?.addEventListener("click", async () => {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) return;
  try {
    const summary = await invoke("reset_attachment_mesh", {
      input: requireInput(),
      atlas: selectedAtlas(),
      skin: att.skin,
      slot: att.slot,
      attachment: att.name,
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    const updated = findAttachmentDetail(att.skin, att.slot, att.name);
    selectAttachment({ slot: att.slot, name: att.name, kind: updated?.kind ?? att.kind, skin: att.skin });
    setMessage(`Đã reset "${att.name}".`);
  } catch (error) {
    setMessage(String(error), true);
  }
});

$("#inspAttSetParentBtn")?.addEventListener("click", () => {
  const att = selectedAttachmentTarget();
  if (!att || !currentSummary?.editable) return;
  const slot = currentSummary.slots.find(s => s.name === att.slot);
  openInspectorModal({
    title: `Select a parent bone for slot "${att.slot}":`,
    fields: [{
      id: "inspModalParentBone",
      type: "select",
      options: currentSummary.bones.map(b => ({ value: b.name, label: b.name })),
      value: slot?.bone_name ?? currentSummary.bones[0]?.name ?? "",
    }],
    onConfirm: async () => {
      const targetBone = $("#inspModalParentBone")?.value;
      if (!targetBone) return;
      try {
        const summary = await invoke("set_slot_bone", {
          input: requireInput(),
          atlas: selectedAtlas(),
          slot: att.slot,
          bone: targetBone,
        });
        closeInspectorModal();
        renderSummary(summary);
        await refreshWorkspacePose(summary.source);
        selectAttachment({ slot: att.slot, name: att.name, kind: att.kind, skin: att.skin });
        setMessage(`Đã gán parent bone "${targetBone}" cho slot "${att.slot}".`);
      } catch (error) {
        setMessage(String(error), true);
      }
    },
  });
});

// Bone Inspector listeners
$("#inspBoneSetParentBtn")?.addEventListener("click", () => {
  const bone = currentBone();
  if (!bone || !currentSummary?.editable) return;
  const currentParent = bone.parent_index !== null && bone.parent_index !== undefined
    ? (currentSummary.bones[bone.parent_index]?.name ?? "")
    : "";
  const options = [
    { value: "", label: "(none / root level)" },
    ...currentSummary.bones.filter(b => b.name !== bone.name).map(b => ({ value: b.name, label: b.name })),
  ];
  openInspectorModal({
    title: `Select parent bone for "${bone.name}":`,
    fields: [{ id: "inspModalBoneParent", type: "select", options, value: currentParent }],
    onConfirm: async () => {
      const parentVal = $("#inspModalBoneParent")?.value ?? "";
      try {
        const summary = await invoke("apply_bone_properties", {
          input: requireInput(),
          atlas: selectedAtlas(),
          bone: bone.name,
          parent: parentVal || null,
          clearParent: !parentVal,
        });
        closeInspectorModal();
        renderSummary(summary);
        await refreshWorkspacePose(summary.source);
        selectBone(summary.bones.find(b => b.name === bone.name));
        setMessage(parentVal ? `Đã đặt parent bone "${parentVal}" cho "${bone.name}".` : `Đã gỡ parent bone khỏi "${bone.name}".`);
      } catch (error) {
        setMessage(String(error), true);
      }
    },
  });
});

$("#inspBoneRenameBtn")?.addEventListener("click", () => {
  const bone = currentBone();
  if (!bone || !currentSummary?.editable) return;
  openInspectorModal({
    title: `Enter a new name for bone "${bone.name}":`,
    fields: [{ id: "inspModalBoneName", type: "text", value: bone.name }],
    onConfirm: async () => {
      const newName = $("#inspModalBoneName")?.value?.trim();
      if (!newName) {
        setMessage("Tên bone không được để trống.", true);
        $("#inspModalBoneName")?.focus();
        return;
      }
      try {
        const summary = await invoke("apply_bone_properties", {
          input: requireInput(),
          atlas: selectedAtlas(),
          bone: bone.name,
          newName,
        });
        closeInspectorModal();
        renderSummary(summary);
        await refreshWorkspacePose(summary.source);
        selectBone(summary.bones.find(b => b.name === newName));
        setMessage(`Đã đổi tên bone thành "${newName}".`);
      } catch (error) {
        setMessage(String(error), true);
      }
    },
  });
});

$("#inspBoneDeleteBtn")?.addEventListener("click", deleteCurrentSelection);

async function handleBoneInheritChange() {
  const bone = currentBone();
  if (!bone || !currentSummary?.editable) return;
  const rot = Boolean($("#inspBoneInhRot").checked);
  const scale = Boolean($("#inspBoneInhScale").checked);
  const reflect = Boolean($("#inspBoneInhReflect").checked);
  const transformMode = checksToTransformMode(rot, scale, reflect);
  try {
    const summary = await invoke("apply_bone_properties", {
      input: requireInput(),
      atlas: selectedAtlas(),
      bone: bone.name,
      transformMode,
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectBone(summary.bones.find(b => b.name === bone.name));
  } catch (error) {
    setMessage(String(error), true);
    updateInspectorPanel();
  }
}
$("#inspBoneInhRot")?.addEventListener("change", handleBoneInheritChange);
$("#inspBoneInhScale")?.addEventListener("change", handleBoneInheritChange);
$("#inspBoneInhReflect")?.addEventListener("change", handleBoneInheritChange);

$("#inspBoneLength")?.addEventListener("change", async () => {
  const bone = currentBone();
  if (!bone || !currentSummary?.editable) return;
  const value = Number($("#inspBoneLength").value);
  if (!Number.isFinite(value) || value < 0) {
    setMessage("Chiều dài bone phải >= 0.", true);
    updateInspectorPanel();
    return;
  }
  try {
    const summary = await invoke("apply_bone_edit", {
      input: requireInput(),
      atlas: selectedAtlas(),
      bone: bone.name,
      property: "length",
      value,
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectBone(summary.bones.find(b => b.name === bone.name));
  } catch (error) {
    setMessage(String(error), true);
    updateInspectorPanel();
  }
});

$("#inspBoneOptName")?.addEventListener("change", () => {
  workspaceOptions.bones.showName = Boolean($("#inspBoneOptName").checked);
  syncWorkspaceOptionDots();
  drawFrame(lastBatches);
});

$("#inspBoneOptSelect")?.addEventListener("change", () => {
  workspaceOptions.bones.selectable = Boolean($("#inspBoneOptSelect").checked);
  syncWorkspaceOptionDots();
  drawFrame(lastBatches);
});

let boneColorInputTimer = null;
async function handleBoneColorChange() {
  const bone = currentBone();
  if (!bone || !currentSummary?.editable) return;
  const alpha = Number($("#inspBoneAlpha").value);
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    setMessage("Alpha phải nằm trong khoảng 0–1.", true);
    updateInspectorPanel();
    return;
  }
  try {
    const color = inputsToRgbaHex($("#inspBoneColor").value, alpha);
    const summary = await invoke("apply_bone_properties", {
      input: requireInput(),
      atlas: selectedAtlas(),
      bone: bone.name,
      color,
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectBone(summary.bones.find(b => b.name === bone.name));
  } catch (error) {
    setMessage(String(error), true);
    updateInspectorPanel();
  }
}
$("#inspBoneColor")?.addEventListener("change", () => {
  clearTimeout(boneColorInputTimer);
  handleBoneColorChange();
});
$("#inspBoneColor")?.addEventListener("input", () => {
  clearTimeout(boneColorInputTimer);
  boneColorInputTimer = setTimeout(() => { handleBoneColorChange(); }, 80);
});
$("#inspBoneAlpha")?.addEventListener("change", handleBoneColorChange);
for (const el of document.querySelectorAll(".spine-insp-input, .spine-alpha-input, [data-transform-field]")) {
  el.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      el.blur();
    }
  });
}

$("#inspBoneNewBtn")?.addEventListener("click", event => {
  event.stopPropagation();
  const btn = $("#inspBoneNewBtn");
  const menu = $("#inspBoneNewMenu");
  if (!btn || !menu || btn.disabled) return;
  const willOpen = menu.classList.contains("hidden");
  menu.classList.toggle("hidden", !willOpen);
  btn.classList.toggle("open", willOpen);
  btn.setAttribute("aria-expanded", String(willOpen));
});

for (const item of document.querySelectorAll("button[data-new-constraint]")) {
  item.addEventListener("click", () => {
    const kind = item.dataset.newConstraint;
    $("#inspBoneNewMenu")?.classList.add("hidden");
    $("#inspBoneNewBtn")?.classList.remove("open");
    $("#inspBoneNewBtn")?.setAttribute("aria-expanded", "false");
    const bone = currentBone();
    if (!bone || !currentSummary?.editable) return;
    const targets = currentSummary.bones.filter(b => b.name !== bone.name);
    if (targets.length === 0) {
      setMessage("Cần thêm bone khác để làm target cho constraint.", true);
      return;
    }
    const existing = new Set((currentSummary.constraints ?? []).map(c => c.name));
    let suffix = (currentSummary.constraints?.length ?? 0) + 1;
    let suggested = `${kind}_${suffix}`;
    while (existing.has(suggested)) suggested = `${kind}_${++suffix}`;
    const labelMap = { ik: "IK Constraint", path: "Path Constraint", transform: "Transform Constraint" };
    openInspectorModal({
      title: `New ${labelMap[kind] ?? kind} for "${bone.name}":`,
      fields: [
        { id: "inspNewConName", label: "Constraint name:", type: "text", value: suggested },
        {
          id: "inspNewConTarget",
          label: "Target bone:",
          type: "select",
          options: targets.map(b => ({ value: b.name, label: b.name })),
          value: targets[0].name,
        },
      ],
      onConfirm: async () => {
        const name = $("#inspNewConName")?.value?.trim();
        const target = $("#inspNewConTarget")?.value;
        if (!name || !target) {
          setMessage("Nhập tên constraint và chọn target.", true);
          return;
        }
        try {
          const summary = await invoke("edit_constraint_structure", {
            input: requireInput(),
            atlas: selectedAtlas(),
            operation: "create",
            kind,
            name,
            bone: bone.name,
            target,
          });
          closeInspectorModal();
          renderSummary(summary);
          await refreshWorkspacePose(summary.source);
          selectConstraint(summary.constraints.find(c => c.name === name));
          setMessage(`Đã tạo ${labelMap[kind] ?? kind} "${name}".`);
        } catch (error) {
          setMessage(String(error), true);
        }
      },
    });
  });
}

// Slot & Constraint Inspector listeners
$("#inspSlotBone")?.addEventListener("change", async () => {
  const slotKey = editorSelection?.type === "slot" ? editorSelection.key : selectedSlotName;
  const slot = currentSummary?.slots.find(s => s.name === slotKey);
  const bone = $("#inspSlotBone")?.value;
  if (!slot || !bone || !currentSummary?.editable) return;
  try {
    const summary = await invoke("set_slot_bone", {
      input: requireInput(),
      atlas: selectedAtlas(),
      slot: slot.name,
      bone,
    });
    renderSummary(summary);
    await refreshWorkspacePose(summary.source);
    selectSlot(summary.slots.find(s => s.name === slot.name));
    setMessage(`Đã đổi bone của slot "${slot.name}" thành "${bone}".`);
  } catch (error) {
    setMessage(String(error), true);
    updateInspectorPanel();
  }
});

$("#inspConstraintDeleteBtn")?.addEventListener("click", deleteCurrentSelection);

// ── File Menu, Import Data Dialog & Export Dialog ─────────────────────────────
const JSON_FORMAT_LABELS = { json: "JSON", javascript: "JavaScript", minimal: "Minimal" };
let exportSettingsInitialized = false;

function closeHeaderPopovers() {
  const filePop = $("#fileMenuPopover");
  const fileBtn = $("#fileMenuBtn");
  if (filePop && !filePop.classList.contains("hidden")) {
    filePop.classList.add("hidden");
    fileBtn?.classList.remove("active");
    fileBtn?.setAttribute("aria-expanded", "false");
  }
  closeAllExportSelectDropdowns();
  $("#importRecentMenu")?.classList.add("hidden");
  $("#exportRecentMenu")?.classList.add("hidden");
  if (typeof closeAnimationRecycledMenu === "function") {
    closeAnimationRecycledMenu();
  }
}

function showRecentFolderMenu(menuEl, storageKey, onPick) {
  if (!menuEl) return;
  const wasHidden = menuEl.classList.contains("hidden");
  closeHeaderPopovers();
  if (!wasHidden) return;
  const folders = getRecentFolders(storageKey);
  menuEl.replaceChildren();
  if (folders.length === 0) {
    const empty = document.createElement("div");
    empty.className = "spine-recent-item";
    empty.textContent = "(Chưa có thư mục gần đây)";
    menuEl.append(empty);
  } else {
    for (const dir of folders) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "spine-recent-item";
      btn.textContent = dir;
      btn.title = dir;
      btn.addEventListener("click", () => {
        onPick(dir);
        menuEl.classList.add("hidden");
      });
      menuEl.append(btn);
    }
  }
  menuEl.classList.remove("hidden");
}

function openImportModal() {
  closeHeaderPopovers();
  const modal = $("#importDataModal");
  const input = $("#importFolderInput");
  if (!modal || !input) return;
  if (!input.value.trim()) {
    const currentDir = currentInputPath ? currentInputPath.replace(/[\\/][^\\/]+$/, "") : "";
    input.value = currentDir || getRecentFolders("spineToolkitRecentImportFolders")[0] || "";
  }
  modal.classList.remove("hidden");
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function closeImportModal() {
  $("#importRecentMenu")?.classList.add("hidden");
  $("#importDataModal")?.classList.add("hidden");
}

const EXPORT_SELECT_DROPDOWNS = [
  ["#exportJsonFormatMenu", "#exportJsonFormatBtn"],
  ["#exportVersionMenu", "#exportVersionBtn"],
];

function closeExportSelectDropdown(menuSel, btnSel) {
  const menu = $(menuSel);
  const btn = $(btnSel);
  if (menu && !menu.classList.contains("hidden")) {
    menu.classList.add("hidden");
    btn?.classList.remove("open");
    btn?.setAttribute("aria-expanded", "false");
  }
}

function closeAllExportSelectDropdowns(exceptMenuSel = null) {
  for (const [menuSel, btnSel] of EXPORT_SELECT_DROPDOWNS) {
    if (menuSel !== exceptMenuSel) closeExportSelectDropdown(menuSel, btnSel);
  }
}

function toggleExportSelectDropdown(menuSel, btnSel) {
  const menu = $(menuSel);
  const btn = $(btnSel);
  if (!menu || !btn) return;
  const openMenu = menu.classList.contains("hidden");
  closeAllExportSelectDropdowns(openMenu ? menuSel : null);
  menu.classList.toggle("hidden", !openMenu);
  btn.classList.toggle("open", openMenu);
  btn.setAttribute("aria-expanded", String(openMenu));
}

function normalizeExportVersion(raw) {
  return String(raw || "").trim().startsWith("4.3") ? "4.3.26" : "3.8.75";
}

function currentExportDataType() {
  return document.querySelector('input[name="exportDataType"]:checked')?.value || "binary";
}

function syncExportModalUi() {
  const dtype = currentExportDataType();
  const isJson = dtype === "json";
  $("#exportPaneTitle").textContent = isJson ? "Export JSON" : "Export Binary";
  $("#exportFormatLabel")?.classList.toggle("hidden", !isJson);
  $("#exportFormatRow")?.classList.toggle("hidden", !isJson);
  if (!exportExtCustom) {
    $("#exportExtensionInput").value = isJson ? ".json" : ".skel";
  }
  const fmtLbl = $("#exportJsonFormatLabel");
  if (fmtLbl) fmtLbl.textContent = JSON_FORMAT_LABELS[exportJsonFormat] ?? "JSON";
  for (const opt of document.querySelectorAll("button[data-json-format]")) {
    opt.classList.toggle("selected", opt.dataset.jsonFormat === exportJsonFormat);
  }
  exportVersion = normalizeExportVersion(exportVersion);
  const verLbl = $("#exportVersionLabel");
  if (verLbl) verLbl.textContent = exportVersion;
  for (const opt of document.querySelectorAll("button[data-export-version]")) {
    opt.classList.toggle("selected", opt.dataset.exportVersion === exportVersion);
  }
}

function collectExportSettings() {
  return {
    type: currentExportDataType(),
    outputDir: $("#exportOutputFolder")?.value.trim() || "",
    extension: $("#exportExtensionInput")?.value.trim() || "",
    jsonFormat: exportJsonFormat,
    version: exportVersion,
    prettyPrint: Boolean($("#exportPrettyPrint")?.checked),
    nonessential: Boolean($("#exportNonessential")?.checked),
    animCleanup: Boolean($("#exportAnimCleanup")?.checked),
    warnings: Boolean($("#exportWarnings")?.checked),
    packAtlas: Boolean($("#exportPackAtlas")?.checked),
    openAfter: Boolean($("#exportOpenAfter")?.checked),
  };
}

function applyExportSettings(cfg, markVersionManual = false) {
  if (!cfg || typeof cfg !== "object") return;
  if (cfg.type === "json" || cfg.type === "binary") {
    const radio = document.querySelector(`input[name="exportDataType"][value="${cfg.type}"]`);
    if (radio) radio.checked = true;
  }
  if (typeof cfg.outputDir === "string" && cfg.outputDir.trim() && $("#exportOutputFolder")) {
    $("#exportOutputFolder").value = cfg.outputDir;
  }
  if (typeof cfg.extension === "string" && $("#exportExtensionInput")) {
    const ext = cfg.extension.trim();
    $("#exportExtensionInput").value = ext;
    exportExtCustom = Boolean(ext && ext !== ".json" && ext !== ".skel");
  }
  if (cfg.jsonFormat && JSON_FORMAT_LABELS[cfg.jsonFormat]) {
    exportJsonFormat = cfg.jsonFormat;
  }
  if (typeof cfg.version === "string" && (markVersionManual || !currentSummary?.export_version)) {
    exportVersion = normalizeExportVersion(cfg.version);
    if (markVersionManual) exportVersionManual = true;
  }
  if (typeof cfg.prettyPrint === "boolean" && $("#exportPrettyPrint")) $("#exportPrettyPrint").checked = cfg.prettyPrint;
  if (typeof cfg.nonessential === "boolean" && $("#exportNonessential")) $("#exportNonessential").checked = cfg.nonessential;
  if (typeof cfg.animCleanup === "boolean" && $("#exportAnimCleanup")) $("#exportAnimCleanup").checked = cfg.animCleanup;
  if (typeof cfg.warnings === "boolean" && $("#exportWarnings")) $("#exportWarnings").checked = cfg.warnings;
  if (typeof cfg.packAtlas === "boolean" && $("#exportPackAtlas")) $("#exportPackAtlas").checked = cfg.packAtlas;
  if (typeof cfg.openAfter === "boolean" && $("#exportOpenAfter")) $("#exportOpenAfter").checked = cfg.openAfter;
  syncExportModalUi();
}

function openExportModal() {
  closeHeaderPopovers();
  const modal = $("#exportModal");
  if (!modal) return;
  if (!exportSettingsInitialized) {
    exportSettingsInitialized = true;
    try {
      const saved = localStorage.getItem("spineToolkitLastExportSettings");
      if (saved) applyExportSettings(JSON.parse(saved), false);
    } catch {
      // ignore invalid preset storage
    }
  }
  if (!exportVersionManual && currentSummary?.export_version) {
    exportVersion = normalizeExportVersion(currentSummary.export_version);
  }
  const outInput = $("#exportOutputFolder");
  if (outInput && !outInput.value.trim()) {
    outInput.value = defaultOutputDir || getRecentFolders("spineToolkitRecentExportFolders")[0] || "";
  }
  $("#exportPackInfo")?.classList.add("hidden");
  syncExportModalUi();
  modal.classList.remove("hidden");
  requestAnimationFrame(() => {
    $("#exportConfirmBtn")?.focus();
  });
}

function closeExportModal() {
  closeAllExportSelectDropdowns();
  $("#exportRecentMenu")?.classList.add("hidden");
  $("#exportModal")?.classList.add("hidden");
}

$("#fileMenuBtn")?.addEventListener("click", event => {
  event.stopPropagation();
  const pop = $("#fileMenuPopover");
  const btn = $("#fileMenuBtn");
  if (!pop || !btn) return;
  const openMenu = pop.classList.contains("hidden");
  closeHeaderPopovers();
  if (openMenu) {
    pop.classList.remove("hidden");
    btn.classList.add("active");
    btn.setAttribute("aria-expanded", "true");
  }
});

$("#menuImportDataBtn")?.addEventListener("click", openImportModal);
$("#menuExportBtn")?.addEventListener("click", openExportModal);

document.addEventListener("pointerdown", event => {
  if (!event.target.closest(".file-menu-wrap")) {
    const pop = $("#fileMenuPopover");
    const btn = $("#fileMenuBtn");
    if (pop && !pop.classList.contains("hidden")) {
      pop.classList.add("hidden");
      btn?.classList.remove("active");
      btn?.setAttribute("aria-expanded", "false");
    }
  }
  if (!event.target.closest(".spine-select-wrap")) {
    closeAllExportSelectDropdowns();
  }
  if (!event.target.closest("#importRecentMenu, #importRecentBtn")) {
    $("#importRecentMenu")?.classList.add("hidden");
  }
  if (!event.target.closest("#exportRecentMenu, #exportRecentBtn")) {
    $("#exportRecentMenu")?.classList.add("hidden");
  }
});

// Import Data Modal listeners
$("#importBrowseBtn")?.addEventListener("click", async () => {
  const selected = await open({ directory: true, multiple: false });
  if (selected && $("#importFolderInput")) {
    $("#importFolderInput").value = selected;
  }
});

$("#importRecentBtn")?.addEventListener("click", event => {
  event.stopPropagation();
  showRecentFolderMenu($("#importRecentMenu"), "spineToolkitRecentImportFolders", dir => {
    if ($("#importFolderInput")) $("#importFolderInput").value = dir;
  });
});

$("#importConfirmBtn")?.addEventListener("click", () => {
  importFolderAssets($("#importFolderInput")?.value).catch(() => {});
});
$("#importCancelBtn")?.addEventListener("click", closeImportModal);
$("#importModalCloseBtn")?.addEventListener("click", closeImportModal);
$("#importDataModal")?.addEventListener("click", event => {
  if (event.target === $("#importDataModal")) closeImportModal();
});

// Export Modal listeners
for (const radio of document.querySelectorAll('input[name="exportDataType"]')) {
  radio.addEventListener("change", syncExportModalUi);
}

$("#exportExtensionInput")?.addEventListener("input", () => {
  const val = $("#exportExtensionInput").value.trim();
  exportExtCustom = Boolean(val);
});

$("#exportJsonFormatBtn")?.addEventListener("click", event => {
  event.stopPropagation();
  toggleExportSelectDropdown("#exportJsonFormatMenu", "#exportJsonFormatBtn");
});

for (const opt of document.querySelectorAll("button[data-json-format]")) {
  opt.addEventListener("click", () => {
    exportJsonFormat = opt.dataset.jsonFormat || "json";
    syncExportModalUi();
    closeExportSelectDropdown("#exportJsonFormatMenu", "#exportJsonFormatBtn");
  });
}

$("#exportVersionBtn")?.addEventListener("click", event => {
  event.stopPropagation();
  toggleExportSelectDropdown("#exportVersionMenu", "#exportVersionBtn");
});

for (const opt of document.querySelectorAll("button[data-export-version]")) {
  opt.addEventListener("click", () => {
    exportVersion = normalizeExportVersion(opt.dataset.exportVersion);
    exportVersionManual = true;
    syncExportModalUi();
    closeExportSelectDropdown("#exportVersionMenu", "#exportVersionBtn");
  });
}

$("#exportBrowseBtn")?.addEventListener("click", async () => {
  const selected = await open({ directory: true, multiple: false });
  if (selected && $("#exportOutputFolder")) {
    $("#exportOutputFolder").value = selected;
  }
});

$("#exportRecentBtn")?.addEventListener("click", event => {
  event.stopPropagation();
  showRecentFolderMenu($("#exportRecentMenu"), "spineToolkitRecentExportFolders", dir => {
    if ($("#exportOutputFolder")) $("#exportOutputFolder").value = dir;
  });
});

$("#exportPackSettingsBtn")?.addEventListener("click", () => {
  $("#exportPackInfo")?.classList.toggle("hidden");
});

$("#exportSavePresetBtn")?.addEventListener("click", async () => {
  const settings = collectExportSettings();
  const content = JSON.stringify(settings, null, 2);
  try {
    localStorage.setItem("spineToolkitLastExportSettings", content);
  } catch {
    // ignore
  }
  try {
    if (typeof save === "function") {
      const target = await save({
        filters: [{ name: "Export settings", extensions: ["json"] }],
        defaultPath: "export.json",
      });
      if (target) {
        await invoke("save_export_preset", { path: target, content });
        setMessage(`Đã lưu cài đặt export vào "${target}".`);
        return;
      }
    }
    setMessage("Đã lưu cấu hình export mặc định.");
  } catch (error) {
    setMessage(String(error), true);
  }
});

$("#exportLoadPresetBtn")?.addEventListener("click", async () => {
  try {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Export settings", extensions: ["json"] }],
    });
    if (!selected) return;
    const content = await invoke("load_export_preset", { path: selected });
    applyExportSettings(JSON.parse(content), true);
    setMessage(`Đã nạp cấu hình export từ "${selected}".`);
  } catch (error) {
    setMessage(String(error), true);
  }
});

$("#exportConfirmBtn")?.addEventListener("click", async () => {
  try {
    const input = requireInput();
    const cfg = collectExportSettings();
    if (!cfg.outputDir) {
      setMessage("Vui lòng chọn Output folder.", true);
      $("#exportOutputFolder")?.focus();
      return;
    }
    if (cfg.type !== "json" && cfg.type !== "binary") {
      setMessage("Hiện chỉ hỗ trợ Export JSON và Export Binary.", true);
      return;
    }
    setBusy(true);
    setMessage("Đang export...");
    const result = await invoke("export_spine", {
      input,
      atlas: selectedAtlas(),
      outputDir: cfg.outputDir,
      format: cfg.type,
      copyTextures: cfg.packAtlas,
      extension: cfg.extension || null,
      jsonFormat: cfg.jsonFormat,
      spineVersion: cfg.version,
      prettyPrint: cfg.prettyPrint,
      nonessential: cfg.nonessential,
      animationCleanup: cfg.animCleanup,
      warnings: cfg.warnings,
      openAfterExport: cfg.openAfter,
    });
    pushRecentFolder("spineToolkitRecentExportFolders", cfg.outputDir);
    try {
      localStorage.setItem("spineToolkitLastExportSettings", JSON.stringify(cfg));
    } catch {
      // ignore
    }
    closeExportModal();
    const fileCount = result?.files?.length ?? 0;
    const warnNote = result?.warnings?.length ? ` (${result.warnings.join(" ")})` : "";
    setMessage(`Đã xuất ${fileCount} file (${cfg.version}) vào ${cfg.outputDir}.${warnNote}`);
  } catch (error) {
    setMessage(String(error), true);
  } finally {
    setBusy(false);
  }
});

$("#exportCancelBtn")?.addEventListener("click", closeExportModal);
$("#exportModalCloseBtn")?.addEventListener("click", closeExportModal);
$("#exportModal")?.addEventListener("click", event => {
  if (event.target === $("#exportModal")) closeExportModal();
});

// ── Animation Selector: Recycled List UI ───────────────────────────────────────
const ANIM_RECYCLED_ROW_HEIGHT = 26;
const ANIM_RECYCLED_OVERSCAN = 3;
let _animRecycledState = null;

function getAnimRecycledState() {
  if (!_animRecycledState) {
    _animRecycledState = {
      allItems: [],
      filteredItems: [],
      pool: [],
      focusedIndex: -1,
      open: false,
      rafPending: false,
      emptyEl: null,
    };
  }
  return _animRecycledState;
}

function createRecycledAnimRow() {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "recycled-list-item";
  row.setAttribute("role", "option");
  const nameEl = document.createElement("span");
  nameEl.className = "recycled-list-name";
  const metaEl = document.createElement("span");
  metaEl.className = "recycled-list-meta";
  row.append(nameEl, metaEl);
  return row;
}

function positionAnimationRecycledMenu() {
  const trigger = $("#workspaceAnimationTrigger");
  const menu = $("#workspaceAnimationMenu");
  if (!trigger || !menu) return;
  const rect = trigger.getBoundingClientRect();
  const width = Math.max(248, Math.round(rect.width));
  menu.style.width = `${width}px`;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  menu.style.left = `${left}px`;

  const estimatedHeight = Math.min(242, Math.max(82, getAnimRecycledState().filteredItems.length * ANIM_RECYCLED_ROW_HEIGHT + 44));
  const spaceBelow = window.innerHeight - rect.bottom - 8;
  const spaceAbove = rect.top - 8;
  if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
    menu.style.top = `${Math.max(8, rect.top - menu.offsetHeight - 4)}px`;
  } else {
    menu.style.top = `${Math.min(window.innerHeight - menu.offsetHeight - 8, rect.bottom + 4)}px`;
  }
}

function renderRecycledAnimationRows() {
  const state = getAnimRecycledState();
  const viewport = $("#workspaceAnimViewport");
  const spacer = $("#workspaceAnimSpacer");
  const poolEl = $("#workspaceAnimPool");
  if (!viewport || !spacer || !poolEl) return;

  const total = state.filteredItems.length;
  spacer.style.height = `${Math.max(ANIM_RECYCLED_ROW_HEIGHT, total * ANIM_RECYCLED_ROW_HEIGHT)}px`;

  if (total === 0) {
    for (const node of state.pool) node.style.display = "none";
    if (!state.emptyEl) {
      state.emptyEl = document.createElement("div");
      state.emptyEl.className = "recycled-list-empty";
      state.emptyEl.textContent = "Không tìm thấy animation";
    }
    if (!state.emptyEl.parentNode) spacer.append(state.emptyEl);
    return;
  }
  state.emptyEl?.remove();

  const viewHeight = viewport.clientHeight || 182;
  const scrollTop = viewport.scrollTop;
  const start = Math.max(0, Math.floor(scrollTop / ANIM_RECYCLED_ROW_HEIGHT) - ANIM_RECYCLED_OVERSCAN);
  const visibleCount = Math.ceil(viewHeight / ANIM_RECYCLED_ROW_HEIGHT) + ANIM_RECYCLED_OVERSCAN * 2;
  const end = Math.min(total - 1, start + visibleCount);
  const needed = Math.max(0, end - start + 1);

  while (state.pool.length < needed) {
    const row = createRecycledAnimRow();
    state.pool.push(row);
    poolEl.append(row);
  }

  const currentVal = elements.workspaceAnimation?.value ?? "";
  for (let i = 0; i < state.pool.length; i += 1) {
    const row = state.pool[i];
    const idx = start + i;
    if (idx > end) {
      row.style.display = "none";
      continue;
    }
    const item = state.filteredItems[idx];
    row.style.display = "flex";
    row.style.transform = `translateY(${idx * ANIM_RECYCLED_ROW_HEIGHT}px)`;
    row.dataset.index = String(idx);
    row.dataset.value = item.value;
    const selected = !item.isCreateNew && item.value === currentVal;
    const focused = idx === state.focusedIndex;
    row.classList.toggle("selected", selected);
    row.classList.toggle("focused", focused);
    row.classList.toggle("is-new", Boolean(item.isCreateNew));
    row.setAttribute("aria-selected", String(selected));
    row.title = item.meta ? `${item.label} (${item.meta})` : item.label;
    row.firstElementChild.textContent = item.label;
    row.lastElementChild.textContent = item.meta ?? "";
  }
}

function applyAnimationRecycledFilter(query = "") {
  const state = getAnimRecycledState();
  const q = String(query || "").trim().toLowerCase();
  if (!q) {
    state.filteredItems = [...state.allItems];
  } else {
    state.filteredItems = state.allItems.filter(
      item => item.isCreateNew || item.label.toLowerCase().includes(q),
    );
  }
  const currentVal = elements.workspaceAnimation?.value ?? "";
  const activeIdx = state.filteredItems.findIndex(item => !item.isCreateNew && item.value === currentVal);
  state.focusedIndex = activeIdx >= 0 ? activeIdx : (state.filteredItems.length ? 0 : -1);
  if (state.open) renderRecycledAnimationRows();
}

function syncAnimationTriggerLabel() {
  const trigger = $("#workspaceAnimationTrigger");
  const label = $("#workspaceAnimationLabel");
  if (!trigger || !label) return;
  const val = elements.workspaceAnimation?.value ?? "";
  const state = getAnimRecycledState();
  const found = state.allItems.find(item => !item.isCreateNew && item.value === val);
  if (found) {
    label.textContent = found.meta ? `${found.label} (${found.meta})` : found.label;
    trigger.title = label.textContent;
  } else if (val && val !== "__new__") {
    label.textContent = val;
    trigger.title = val;
  } else {
    label.textContent = currentSummary?.animations?.length ? "Chọn animation..." : "(Chưa có animation)";
    trigger.title = label.textContent;
  }
  trigger.disabled = Boolean(elements.workspaceAnimation?.disabled);
  if (state.open) renderRecycledAnimationRows();
}

function syncAnimationRecycledPicker(summary, selectedValue) {
  const state = getAnimRecycledState();
  const animations = summary?.animations ?? [];
  const items = animations.map(anim => ({
    value: anim.name,
    label: anim.name,
    meta: `${Number(anim.duration ?? 0).toFixed(2)}s`,
    isCreateNew: false,
  }));
  if (summary?.editable) {
    items.push({
      value: "__new__",
      label: "+ New animation...",
      meta: "New",
      isCreateNew: true,
    });
  }
  state.allItems = items;
  if ($("#workspaceAnimationCount")) {
    $("#workspaceAnimationCount").textContent = String(animations.length);
  }
  applyAnimationRecycledFilter($("#workspaceAnimationFilter")?.value ?? "");
  syncAnimationTriggerLabel();
  if (selectedValue !== undefined && elements.workspaceAnimation) {
    elements.workspaceAnimation.value = selectedValue;
    syncAnimationTriggerLabel();
  }
}

function resetAnimationRecycledPicker() {
  const state = getAnimRecycledState();
  state.allItems = [];
  state.filteredItems = [];
  state.focusedIndex = -1;
  closeAnimationRecycledMenu();
  if ($("#workspaceAnimationFilter")) $("#workspaceAnimationFilter").value = "";
  if ($("#workspaceAnimationCount")) $("#workspaceAnimationCount").textContent = "0";
  if ($("#workspaceAnimationLabel")) $("#workspaceAnimationLabel").textContent = "(Chưa có animation)";
  if ($("#workspaceAnimationTrigger")) $("#workspaceAnimationTrigger").disabled = true;
}

function closeAnimationRecycledMenu() {
  const state = getAnimRecycledState();
  if (!state.open) return;
  state.open = false;
  $("#workspaceAnimationMenu")?.classList.add("hidden");
  const trigger = $("#workspaceAnimationTrigger");
  trigger?.classList.remove("open");
  trigger?.setAttribute("aria-expanded", "false");
}

function selectAnimationFromRecycledItem(item) {
  if (!item) return;
  closeAnimationRecycledMenu();
  if (item.isCreateNew || item.value === "__new__") {
    openAnimationCreateModal();
    return;
  }
  if (!elements.workspaceAnimation) return;
  elements.workspaceAnimation.value = item.value;
  lastSelectedAnimation = item.value;
  syncAnimationTriggerLabel();
  refreshAnimationTimelines(!previewing);
}

function openAnimationRecycledMenu() {
  const trigger = $("#workspaceAnimationTrigger");
  const menu = $("#workspaceAnimationMenu");
  const viewport = $("#workspaceAnimViewport");
  const filter = $("#workspaceAnimationFilter");
  if (!trigger || !menu || trigger.disabled) return;
  const state = getAnimRecycledState();
  if (state.open) {
    closeAnimationRecycledMenu();
    return;
  }
  closeHeaderPopovers();
  state.open = true;
  if (filter) filter.value = "";
  applyAnimationRecycledFilter("");
  menu.classList.remove("hidden");
  trigger.classList.add("open");
  trigger.setAttribute("aria-expanded", "true");
  positionAnimationRecycledMenu();
  if (viewport && state.focusedIndex >= 0) {
    const targetTop = Math.max(0, state.focusedIndex * ANIM_RECYCLED_ROW_HEIGHT - Math.floor((viewport.clientHeight || 182) / 2));
    viewport.scrollTop = targetTop;
  }
  renderRecycledAnimationRows();
  requestAnimationFrame(() => {
    positionAnimationRecycledMenu();
    filter?.focus();
    filter?.select();
  });
}

$("#workspaceAnimationTrigger")?.addEventListener("click", event => {
  event.stopPropagation();
  openAnimationRecycledMenu();
});

$("#workspaceAnimPool")?.addEventListener("click", event => {
  const row = event.target.closest(".recycled-list-item");
  if (!row) return;
  const idx = Number(row.dataset.index);
  const item = getAnimRecycledState().filteredItems[idx];
  selectAnimationFromRecycledItem(item);
});

$("#workspaceAnimViewport")?.addEventListener("scroll", () => {
  const state = getAnimRecycledState();
  if (!state.open || state.rafPending) return;
  state.rafPending = true;
  requestAnimationFrame(() => {
    state.rafPending = false;
    if (state.open) renderRecycledAnimationRows();
  });
}, { passive: true });

$("#workspaceAnimationFilter")?.addEventListener("input", event => {
  applyAnimationRecycledFilter(event.target.value);
  const viewport = $("#workspaceAnimViewport");
  if (viewport) viewport.scrollTop = 0;
  renderRecycledAnimationRows();
});

$("#workspaceAnimationMenu")?.addEventListener("keydown", event => {
  const state = getAnimRecycledState();
  if (!state.open) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeAnimationRecycledMenu();
    $("#workspaceAnimationTrigger")?.focus();
    return;
  }
  if (!state.filteredItems.length) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    state.focusedIndex = Math.min(state.filteredItems.length - 1, state.focusedIndex + 1);
    const viewport = $("#workspaceAnimViewport");
    if (viewport) {
      const bottom = (state.focusedIndex + 1) * ANIM_RECYCLED_ROW_HEIGHT;
      if (bottom > viewport.scrollTop + viewport.clientHeight) {
        viewport.scrollTop = bottom - viewport.clientHeight;
      }
    }
    renderRecycledAnimationRows();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    state.focusedIndex = Math.max(0, state.focusedIndex - 1);
    const viewport = $("#workspaceAnimViewport");
    if (viewport) {
      const top = state.focusedIndex * ANIM_RECYCLED_ROW_HEIGHT;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
    }
    renderRecycledAnimationRows();
  } else if (event.key === "Enter") {
    event.preventDefault();
    const item = state.filteredItems[state.focusedIndex];
    if (item) selectAnimationFromRecycledItem(item);
  }
});

document.addEventListener("pointerdown", event => {
  const state = getAnimRecycledState();
  if (!state.open) return;
  if (!event.target.closest("#workspaceAnimationPicker")) {
    closeAnimationRecycledMenu();
  }
});

window.addEventListener("resize", () => {
  if (getAnimRecycledState().open) positionAnimationRecycledMenu();
});
