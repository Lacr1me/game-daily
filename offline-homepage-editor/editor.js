(() => {
  "use strict";

  const STORAGE_KEY = "springhues-offline-homepage-layout-v1";
  const VERSION = 1;
  const MIN_WIDTH = 24;
  const MIN_HEIGHT = 20;
  const HISTORY_LIMIT = 80;
  const directions = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

  const canvas = document.getElementById("homepageCanvas");
  const elements = [...document.querySelectorAll("[data-editor-element]")];
  const selectionName = document.getElementById("selectionName");
  const geometryFields = document.getElementById("geometryFields");
  const appearanceFields = document.getElementById("appearanceFields");
  const layerFields = document.getElementById("layerFields");
  const saveStatus = document.getElementById("saveStatus");
  const toast = document.getElementById("editorToast");
  const importFile = document.getElementById("importFile");
  const undoButton = document.getElementById("undoButton");
  const redoButton = document.getElementById("redoButton");

  const fields = {
    x: document.getElementById("fieldX"),
    y: document.getElementById("fieldY"),
    width: document.getElementById("fieldWidth"),
    height: document.getElementById("fieldHeight"),
    textColor: document.getElementById("textColor"),
    backgroundColor: document.getElementById("backgroundColor"),
    borderColor: document.getElementById("borderColor"),
    opacity: document.getElementById("opacity"),
    opacityValue: document.getElementById("opacityValue")
  };

  let selected = null;
  let pointerAction = null;
  let history = [];
  let historyIndex = -1;
  let toastTimer = 0;

  for (const element of elements) {
    for (const direction of directions) {
      const handle = document.createElement("span");
      handle.className = "resize-handle";
      handle.dataset.direction = direction;
      handle.setAttribute("aria-hidden", "true");
      element.append(handle);
    }
    element.addEventListener("pointerdown", beginPointerAction);
    element.addEventListener("focus", () => selectElement(element));
  }

  const initialState = captureState();
  restoreSavedState();
  history = [captureState()];
  historyIndex = 0;
  updateHistoryButtons();

  canvas.addEventListener("pointerdown", (event) => {
    if (event.target === canvas || event.target.classList.contains("paper-grain")) selectElement(null);
  });
  document.addEventListener("pointermove", movePointerAction);
  document.addEventListener("pointerup", endPointerAction);
  document.addEventListener("pointercancel", endPointerAction);
  document.addEventListener("keydown", handleKeyboard);

  for (const input of [fields.x, fields.y, fields.width, fields.height]) {
    input.addEventListener("input", updateGeometryFromInspector);
    input.addEventListener("change", () => commitChange("位置与大小已更新"));
  }
  fields.textColor.addEventListener("input", () => {
    if (!selected) return;
    selected.style.color = fields.textColor.value;
    selected.dataset.textOverride = "true";
  });
  fields.textColor.addEventListener("change", () => commitChange("文字颜色已更新"));
  fields.backgroundColor.addEventListener("input", () => {
    if (selected) selected.style.backgroundColor = fields.backgroundColor.value;
  });
  fields.backgroundColor.addEventListener("change", () => commitChange("背景颜色已更新"));
  fields.borderColor.addEventListener("input", () => {
    if (!selected) return;
    selected.style.borderColor = fields.borderColor.value;
    selected.style.borderStyle = "solid";
    selected.style.borderWidth = "1px";
  });
  fields.borderColor.addEventListener("change", () => commitChange("边框颜色已更新"));
  fields.opacity.addEventListener("input", () => {
    if (!selected) return;
    selected.style.opacity = String(Number(fields.opacity.value) / 100);
    fields.opacityValue.value = `${fields.opacity.value}%`;
  });
  fields.opacity.addEventListener("change", () => commitChange("透明度已更新"));

  document.querySelectorAll("[data-clear]").forEach((button) => {
    button.addEventListener("click", () => clearAppearance(button.dataset.clear));
  });
  document.getElementById("sendBackward").addEventListener("click", () => changeLayer(-1));
  document.getElementById("bringForward").addEventListener("click", () => changeLayer(1));
  document.getElementById("undoButton").addEventListener("click", undo);
  document.getElementById("redoButton").addEventListener("click", redo);
  document.getElementById("saveButton").addEventListener("click", () => saveState(true));
  document.getElementById("previewButton").addEventListener("click", enterPreview);
  document.getElementById("exitPreviewButton").addEventListener("click", exitPreview);
  document.getElementById("exportButton").addEventListener("click", exportState);
  document.getElementById("importButton").addEventListener("click", () => importFile.click());
  document.getElementById("resetButton").addEventListener("click", resetState);
  importFile.addEventListener("change", importState);

  function beginPointerAction(event) {
    if (document.body.classList.contains("preview-mode") || event.button !== 0) return;
    const element = event.currentTarget;
    selectElement(element);
    const handle = event.target.closest(".resize-handle");
    const rect = readRect(element);
    pointerAction = {
      pointerId: event.pointerId,
      type: handle ? "resize" : "drag",
      direction: handle?.dataset.direction || "",
      startX: event.clientX,
      startY: event.clientY,
      rect
    };
    element.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function movePointerAction(event) {
    if (!pointerAction || !selected || event.pointerId !== pointerAction.pointerId) return;
    const dx = event.clientX - pointerAction.startX;
    const dy = event.clientY - pointerAction.startY;
    if (pointerAction.type === "drag") {
      setRect(selected, {
        left: clamp(pointerAction.rect.left + dx, 0, canvas.clientWidth - MIN_WIDTH),
        top: clamp(pointerAction.rect.top + dy, 0, canvas.clientHeight - MIN_HEIGHT),
        width: pointerAction.rect.width,
        height: pointerAction.rect.height
      });
    } else {
      resizeSelected(dx, dy);
    }
    syncGeometryFields();
  }

  function endPointerAction(event) {
    if (!pointerAction || event.pointerId !== pointerAction.pointerId) return;
    pointerAction = null;
    commitChange("布局已自动保存");
  }

  function resizeSelected(dx, dy) {
    const start = pointerAction.rect;
    const direction = pointerAction.direction;
    let left = start.left;
    let top = start.top;
    let width = start.width;
    let height = start.height;

    if (direction.includes("e")) width = clamp(start.width + dx, MIN_WIDTH, canvas.clientWidth - start.left);
    if (direction.includes("s")) height = clamp(start.height + dy, MIN_HEIGHT, canvas.clientHeight - start.top);
    if (direction.includes("w")) {
      left = clamp(start.left + dx, 0, start.left + start.width - MIN_WIDTH);
      width = start.width + (start.left - left);
    }
    if (direction.includes("n")) {
      top = clamp(start.top + dy, 0, start.top + start.height - MIN_HEIGHT);
      height = start.height + (start.top - top);
    }
    setRect(selected, { left, top, width, height });
  }

  function selectElement(element) {
    if (selected === element) return;
    selected?.classList.remove("is-selected");
    selected = element;
    selected?.classList.add("is-selected");
    const hasSelection = Boolean(selected);
    geometryFields.disabled = !hasSelection;
    appearanceFields.disabled = !hasSelection;
    layerFields.disabled = !hasSelection;
    selectionName.textContent = selected?.dataset.label || "尚未选择";
    if (selected) syncInspector();
  }

  function syncInspector() {
    syncGeometryFields();
    const computed = getComputedStyle(selected);
    fields.textColor.value = colorToHex(computed.color, "#151412");
    fields.backgroundColor.value = colorToHex(computed.backgroundColor, "#f5f1e8");
    fields.borderColor.value = colorToHex(computed.borderColor, "#d8d0c2");
    fields.opacity.value = String(Math.round(Number(computed.opacity) * 100));
    fields.opacityValue.value = `${fields.opacity.value}%`;
  }

  function syncGeometryFields() {
    if (!selected) return;
    const rect = readRect(selected);
    fields.x.value = String(Math.round(rect.left));
    fields.y.value = String(Math.round(rect.top));
    fields.width.value = String(Math.round(rect.width));
    fields.height.value = String(Math.round(rect.height));
  }

  function updateGeometryFromInspector() {
    if (!selected) return;
    const width = clamp(numberValue(fields.width, selected.offsetWidth), MIN_WIDTH, canvas.clientWidth);
    const height = clamp(numberValue(fields.height, selected.offsetHeight), MIN_HEIGHT, canvas.clientHeight);
    const left = clamp(numberValue(fields.x, selected.offsetLeft), 0, canvas.clientWidth - MIN_WIDTH);
    const top = clamp(numberValue(fields.y, selected.offsetTop), 0, canvas.clientHeight - MIN_HEIGHT);
    setRect(selected, {
      left,
      top,
      width: Math.min(width, canvas.clientWidth - left),
      height: Math.min(height, canvas.clientHeight - top)
    });
  }

  function clearAppearance(property) {
    if (!selected) return;
    if (property === "color") {
      selected.style.removeProperty("color");
      delete selected.dataset.textOverride;
    } else if (property === "backgroundColor") {
      selected.style.removeProperty("background-color");
    } else if (property === "borderColor") {
      selected.style.removeProperty("border-color");
      selected.style.removeProperty("border-style");
      selected.style.removeProperty("border-width");
    }
    syncInspector();
    commitChange("颜色设置已清除");
  }

  function changeLayer(delta) {
    if (!selected) return;
    const current = Number.parseInt(selected.style.zIndex || "1", 10);
    selected.style.zIndex = String(clamp(current + delta, 0, 99));
    commitChange(delta > 0 ? "元素已上移一层" : "元素已下移一层");
  }

  function handleKeyboard(event) {
    const target = event.target;
    const isFormControl = target instanceof HTMLInputElement || target instanceof HTMLButtonElement;
    if (event.key === "Escape" && document.body.classList.contains("preview-mode")) {
      exitPreview();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      saveState(true);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      event.shiftKey ? redo() : undo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
      return;
    }
    if (!selected || isFormControl || document.body.classList.contains("preview-mode")) return;
    const movement = event.shiftKey ? 10 : 1;
    const rect = readRect(selected);
    const offsets = {
      ArrowLeft: [-movement, 0],
      ArrowRight: [movement, 0],
      ArrowUp: [0, -movement],
      ArrowDown: [0, movement]
    };
    if (!offsets[event.key]) return;
    event.preventDefault();
    const [dx, dy] = offsets[event.key];
    setRect(selected, {
      left: clamp(rect.left + dx, 0, canvas.clientWidth - MIN_WIDTH),
      top: clamp(rect.top + dy, 0, canvas.clientHeight - MIN_HEIGHT),
      width: rect.width,
      height: rect.height
    });
    syncGeometryFields();
    commitChange("元素位置已更新");
  }

  function captureState() {
    return {
      version: VERSION,
      canvas: { width: canvas.clientWidth, height: canvas.clientHeight },
      elements: Object.fromEntries(elements.map((element) => [element.dataset.key, captureElement(element)]))
    };
  }

  function captureElement(element) {
    const rect = readRect(element);
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      zIndex: Number.parseInt(element.style.zIndex || "1", 10),
      color: element.style.color || "",
      backgroundColor: element.style.backgroundColor || "",
      borderColor: element.style.borderColor || "",
      borderStyle: element.style.borderStyle || "",
      borderWidth: element.style.borderWidth || "",
      opacity: element.style.opacity || "",
      textOverride: element.dataset.textOverride === "true"
    };
  }

  function applyState(state) {
    if (!isValidState(state)) throw new Error("布局文件格式无效");
    for (const element of elements) {
      const value = state.elements[element.dataset.key];
      if (!value) continue;
      const left = clamp(value.left, 0, canvas.clientWidth - MIN_WIDTH);
      const top = clamp(value.top, 0, canvas.clientHeight - MIN_HEIGHT);
      setRect(element, {
        left, top,
        width: clamp(value.width, MIN_WIDTH, canvas.clientWidth - left),
        height: clamp(value.height, MIN_HEIGHT, canvas.clientHeight - top)
      });
      element.style.zIndex = String(clampNumber(value.zIndex, 0, 99));
      setSafeStyle(element, "color", value.color);
      setSafeStyle(element, "backgroundColor", value.backgroundColor);
      setSafeStyle(element, "borderColor", value.borderColor);
      setSafeStyle(element, "borderStyle", value.borderStyle);
      setSafeStyle(element, "borderWidth", value.borderWidth);
      setSafeStyle(element, "opacity", value.opacity);
      if (value.textOverride) element.dataset.textOverride = "true";
      else delete element.dataset.textOverride;
    }
    if (selected) syncInspector();
  }

  function commitChange(message) {
    const state = captureState();
    const serialized = JSON.stringify(state);
    if (history[historyIndex] && JSON.stringify(history[historyIndex]) === serialized) return;
    history.splice(historyIndex + 1);
    history.push(state);
    if (history.length > HISTORY_LIMIT) history.shift();
    historyIndex = history.length - 1;
    updateHistoryButtons();
    saveState(false, message);
  }

  function undo() {
    if (historyIndex <= 0) return;
    historyIndex -= 1;
    applyState(history[historyIndex]);
    saveState(false, "已撤销");
    updateHistoryButtons();
  }

  function redo() {
    if (historyIndex >= history.length - 1) return;
    historyIndex += 1;
    applyState(history[historyIndex]);
    saveState(false, "已重做");
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    undoButton.disabled = historyIndex <= 0;
    redoButton.disabled = historyIndex >= history.length - 1;
  }

  function saveState(showToast, message = "布局已保存到本机") {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(captureState()));
      saveStatus.textContent = message;
      if (showToast) showMessage(message);
    } catch {
      saveStatus.textContent = "浏览器阻止了本地保存，请导出布局文件";
      showMessage("无法写入本地存储，请使用“导出布局”");
    }
  }

  function restoreSavedState() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return;
      applyState(JSON.parse(saved));
      saveStatus.textContent = "已恢复上次保存的布局";
    } catch {
      saveStatus.textContent = "保存记录无效，已使用初始布局";
    }
  }

  function resetState() {
    if (!window.confirm("确定恢复初始首页布局吗？当前本地修改会被覆盖。")) return;
    applyState(initialState);
    selectElement(null);
    commitChange("已恢复初始布局");
    showMessage("已恢复初始布局");
  }

  function exportState() {
    const content = JSON.stringify(captureState(), null, 2);
    const blob = new Blob([content], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `springhues-homepage-layout-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showMessage("布局文件已导出");
  }

  async function importState() {
    const file = importFile.files?.[0];
    importFile.value = "";
    if (!file) return;
    try {
      const state = JSON.parse(await file.text());
      applyState(state);
      commitChange("已导入布局文件");
      showMessage("布局导入成功");
    } catch (error) {
      showMessage(error instanceof Error ? error.message : "布局导入失败");
    }
  }

  function enterPreview() {
    selectElement(null);
    document.body.classList.add("preview-mode");
    window.scrollTo(0, 0);
  }

  function exitPreview() {
    document.body.classList.remove("preview-mode");
  }

  function setRect(element, rect) {
    element.style.left = `${round(rect.left)}px`;
    element.style.top = `${round(rect.top)}px`;
    element.style.width = `${round(rect.width)}px`;
    element.style.height = `${round(rect.height)}px`;
  }

  function readRect(element) {
    return {
      left: element.offsetLeft,
      top: element.offsetTop,
      width: element.offsetWidth,
      height: element.offsetHeight
    };
  }

  function isValidState(state) {
    const items = state?.elements;
    if (state?.version !== VERSION || !items || typeof items !== "object" || Array.isArray(items)) return false;
    // 在修改画布和自动保存前，先完整检查所有会被应用的元素。允许只导入部分模块。
    const known = elements.filter(element => Object.hasOwn(items, element.dataset.key));
    return known.length > 0 && known.every(element => {
      const item = items[element.dataset.key];
      return item && [item.left, item.top, item.width, item.height].every(Number.isFinite)
        && item.width > 0 && item.height > 0
        && (item.zIndex === undefined || Number.isFinite(item.zIndex));
    });
  }

  function setSafeStyle(element, property, value) {
    const text = typeof value === "string" ? value.trim() : "";
    if (text && !/[;{}]|url\s*\(/i.test(text)) element.style[property] = text;
    else element.style.removeProperty(property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`));
  }

  function colorToHex(value, fallback) {
    if (!value || value === "transparent") return fallback;
    if (/^#[0-9a-f]{6}$/i.test(value)) return value;
    const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (!match) return fallback;
    return `#${[match[1], match[2], match[3]].map((part) => Number(part).toString(16).padStart(2, "0")).join("")}`;
  }

  function numberValue(input, fallback) {
    const value = Number(input.value);
    return Number.isFinite(value) ? value : fallback;
  }

  function clampNumber(value, min, max) {
    const number = Number(value);
    return clamp(Number.isFinite(number) ? number : min, min, max);
  }

  function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }
  function round(value) { return Math.round(value * 100) / 100; }

  function showMessage(message) {
    window.clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add("show");
    toastTimer = window.setTimeout(() => toast.classList.remove("show"), 1800);
  }
})();
