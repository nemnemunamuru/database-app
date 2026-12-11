import { useEffect, useRef, useState } from "react";
import mermaid from "mermaid";
import { TransformWrapper, TransformComponent, useControls } from "react-zoom-pan-pinch";
import { Box, IconButton, Tooltip, Typography } from "@mui/material";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import FitScreenIcon from "@mui/icons-material/FitScreen";

let _initialized = false;

interface Props {
  chart: string;
  darkMode?: boolean;
}

function ZoomControls() {
  const { zoomIn, zoomOut, resetTransform } = useControls();
  return (
    <Box sx={{ display: "flex", gap: 0.5, mb: 1 }}>
      <Tooltip title="Zoom in">
        <IconButton size="small" onClick={() => zoomIn()}><ZoomInIcon /></IconButton>
      </Tooltip>
      <Tooltip title="Zoom out">
        <IconButton size="small" onClick={() => zoomOut()}><ZoomOutIcon /></IconButton>
      </Tooltip>
      <Tooltip title="Reset">
        <IconButton size="small" onClick={() => resetTransform()}><FitScreenIcon /></IconButton>
      </Tooltip>
    </Box>
  );
}

function highlightRoleColumns(svgEl: SVGSVGElement) {
  const svgNs = "http://www.w3.org/2000/svg";
  const hostEl = svgEl.parentElement;
  const highlightKeys = new Set<string>();
  svgEl.querySelectorAll('[data-role-highlight="true"]').forEach((el) => el.remove());
  hostEl?.querySelectorAll('[data-role-overlay="true"]').forEach((el) => el.remove());
  if (hostEl) hostEl.style.position = "relative";

  const addSvgBackplate = (anchorEl: SVGGraphicsElement, padX: number, padY: number) => {
    const box = anchorEl.getBBox();
    if (box.width <= 0 || box.height <= 0) return false;

    const key = [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)].join(":");
    if (highlightKeys.has(key)) return true;
    highlightKeys.add(key);

    const rect = document.createElementNS(svgNs, "rect");
    rect.setAttribute("data-role-highlight", "true");
    rect.setAttribute("x", String(box.x - padX));
    rect.setAttribute("y", String(box.y - padY));
    rect.setAttribute("width", String(box.width + padX * 2));
    rect.setAttribute("height", String(box.height + padY * 2));
    rect.setAttribute("rx", "4");
    rect.setAttribute("fill", "#fff59d");
    rect.setAttribute("stroke", "#fdd835");
    rect.setAttribute("stroke-width", "1");
    rect.setAttribute("opacity", "0.95");
    anchorEl.parentElement?.insertBefore(rect, anchorEl);
    return true;
  };

  const parseTranslate = (value: string | null) => {
    const match = value?.match(/translate\(\s*([-0-9.]+)[ ,]+([-0-9.]+)\s*\)/);
    if (!match) return null;
    return { x: Number(match[1]), y: Number(match[2]) };
  };

  const colorRoleRow = (foreignObjectEl: SVGGraphicsElement) => {
    const labelGroup = foreignObjectEl.closest("g.label") as SVGGElement | null;
    const entityGroup = foreignObjectEl.closest("g.node") as SVGGElement | null;
    const labelPos = parseTranslate(labelGroup?.getAttribute("transform") ?? null);
    if (!labelGroup || !entityGroup || !labelPos) return false;

    const roleY = labelPos.y + foreignObjectEl.getBBox().height / 2;
    const rowGroup = Array.from(entityGroup.querySelectorAll<SVGGElement>('g[class^="row-rect"]'))
      .find((group) => {
        const box = group.getBBox();
        return roleY >= box.y && roleY <= box.y + box.height;
      });
    if (!rowGroup) return false;

    const fillShape = rowGroup.querySelector<SVGGraphicsElement>('path[fill]:not([fill="none"]), rect[fill]:not([fill="none"])');
    if (fillShape) {
      fillShape.style.setProperty("fill", "#fff59d", "important");
      fillShape.style.setProperty("fill-opacity", "1", "important");
    }
    rowGroup.querySelectorAll<SVGGraphicsElement>('path[stroke]:not([stroke="none"]), rect[stroke]:not([stroke="none"])')
      .forEach((line) => line.style.setProperty("stroke", "#fdd835", "important"));

    Array.from(entityGroup.querySelectorAll<SVGGElement>("g.label"))
      .filter((group) => {
        const pos = parseTranslate(group.getAttribute("transform"));
        return pos ? Math.abs(pos.y - labelPos.y) < 1 : false;
      })
      .forEach((group) => {
        group.querySelectorAll<SVGForeignObjectElement>("foreignObject").forEach((el) => {
          const originalWidth = el.getAttribute("data-role-original-width") ?? el.getAttribute("width");
          if (originalWidth) el.setAttribute("data-role-original-width", originalWidth);
          const width = Number(originalWidth);
          if (Number.isFinite(width)) el.setAttribute("width", String(width + 24));
          el.style.setProperty("overflow", "visible", "important");
        });
        group.querySelectorAll<HTMLElement>("foreignObject *").forEach((el) => {
          el.style.setProperty("color", "#111", "important");
          el.style.setProperty("font-weight", "500", "important");
          el.style.setProperty("overflow", "visible", "important");
          el.style.setProperty("max-width", "none", "important");
        });
        group.querySelectorAll<SVGElement>("text, tspan").forEach((el) => {
          el.style.setProperty("fill", "#111", "important");
          el.style.setProperty("font-weight", "500", "important");
        });
      });
    return true;
  };

  const roleElements = new Set<Element>();
  Array.from(svgEl.querySelectorAll("text, tspan, foreignObject *"))
    .filter((el) => (el.textContent ?? "").includes("_role"))
    .forEach((el) => roleElements.add(el));

  const walker = document.createTreeWalker(svgEl, NodeFilter.SHOW_TEXT);
  let textNode = walker.nextNode();
  while (textNode) {
    if ((textNode.textContent ?? "").includes("_role") && textNode.parentElement) {
      roleElements.add(textNode.parentElement);
    }
    textNode = walker.nextNode();
  }

  for (const roleEl of roleElements) {
    if (roleEl instanceof HTMLElement) {
      roleEl.style.setProperty("color", "#111", "important");
      roleEl.style.setProperty("font-weight", "500", "important");
      roleEl.style.setProperty("overflow", "visible", "important");
      roleEl.style.setProperty("max-width", "none", "important");
      const foreignObjectEl = roleEl.closest("foreignObject");
      if (foreignObjectEl instanceof SVGGraphicsElement) {
        try {
          if (!colorRoleRow(foreignObjectEl)) addSvgBackplate(foreignObjectEl, 4, 2);
        } catch {
          roleEl.style.setProperty("background-color", "#fff59d", "important");
        }
      }
      continue;
    }

    if (!(roleEl instanceof SVGGraphicsElement)) continue;

    const anchorEl = roleEl instanceof SVGTSpanElement
      ? roleEl.closest("text") as SVGGraphicsElement | null
      : roleEl;
    if (!anchorEl) continue;

    roleEl.style.setProperty("fill", "#5f4b00", "important");
    roleEl.style.setProperty("font-weight", "700", "important");
    anchorEl.style.setProperty("fill", "#5f4b00", "important");
    anchorEl.style.setProperty("font-weight", "700", "important");

    try {
      anchorEl.getBBox(); // force layout so getBoundingClientRect() below is accurate
      const screenBox = anchorEl.getBoundingClientRect();

      const centerX = screenBox.left + screenBox.width / 2;
      const centerY = screenBox.top + screenBox.height / 2;
      const containingCells = Array.from(svgEl.querySelectorAll<SVGGraphicsElement>("rect, path, polygon"))
        .map((el) => {
          try {
            return { el, box: el.getBoundingClientRect() };
          } catch {
            return null;
          }
        })
        .filter((entry): entry is { el: SVGGraphicsElement; box: DOMRect } => {
          if (!entry) return false;
          const b = entry.box;
          return centerX >= b.left && centerX <= b.right
            && centerY >= b.top && centerY <= b.bottom
            && b.width >= screenBox.width * 0.8
            && b.height >= screenBox.height * 0.8
            && b.width < screenBox.width * 20
            && b.height < screenBox.height * 5;
        })
        .sort((a, b) => (a.box.width * a.box.height) - (b.box.width * b.box.height));
      const cell = containingCells[0]?.el;
      if (cell) {
        cell.style.setProperty("fill", "#fff176", "important");
        cell.style.setProperty("fill-opacity", "0.95", "important");
        cell.style.setProperty("stroke", "#fdd835", "important");
        continue;
      }

      addSvgBackplate(anchorEl, 4, 2);
    } catch {
      roleEl.style.setProperty("fill", "#fdd835", "important");
    }
  }
}

export default function MermaidChart({ chart, darkMode }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    mermaid.initialize({
      startOnLoad: false,
      theme: darkMode ? "dark" : "default",
      suppressErrorRendering: true,   // prevent mermaid from writing errors to document.body
    });
    _initialized = true;
  }, [darkMode]);

  useEffect(() => {
    if (!_initialized || !ref.current) return;
    setRenderError(null);
    const id = `mermaid-${Math.random().toString(36).slice(2)}`;
    mermaid
      .render(id, chart)
      .then(({ svg }) => {
        if (!ref.current) return;
        ref.current.innerHTML = svg;
        // Make the SVG fill naturally without max-width cap
        const svgEl = ref.current.querySelector("svg");
        if (svgEl) {
          svgEl.removeAttribute("width");
          svgEl.removeAttribute("height");
          svgEl.style.width = "100%";
          svgEl.style.height = "auto";
          svgEl.style.maxWidth = "none";
          svgEl.style.minWidth = "1200px";
          if (/^\s*erDiagram\b/.test(chart)) {
            highlightRoleColumns(svgEl);
            requestAnimationFrame(() => highlightRoleColumns(svgEl));
            window.setTimeout(() => highlightRoleColumns(svgEl), 50);
          }
        }
      })
      .catch((err: unknown) => {
        setRenderError(err instanceof Error ? err.message : String(err));
        // Remove any orphan elements mermaid may have left in the body
        document.querySelectorAll(`#${id}, [id^="mermaid-"]`).forEach(el => {
          if (!el.closest("[data-mermaid-chart]")) el.remove();
        });
      });
  }, [chart, darkMode]);

  const viewerHeight = "calc(100vh - 220px)";

  return (
    <Box
      data-mermaid-chart
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        p: 1,
        bgcolor: "background.paper",
        height: viewerHeight,
        display: "flex",
        flexDirection: "column",
      }}
    >
      {renderError ? (
        <Box sx={{ p: 2 }}>
          <Typography color="error" variant="body2" sx={{ whiteSpace: "pre-wrap", fontFamily: "monospace" }}>
            Mermaid render error:{"\n"}{renderError}
          </Typography>
        </Box>
      ) : (
        <TransformWrapper
          minScale={0.1}
          maxScale={5}
          wheel={{ step: 0.006 }}
          doubleClick={{ disabled: false }}
          centerOnInit
        >
          <>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, mb: 0.5 }}>
              <ZoomControls />
              <small style={{ color: "gray", marginLeft: 8 }}>
                Scroll to zoom · Drag to pan · Double-click to zoom in
              </small>
            </Box>
            <TransformComponent
              wrapperStyle={{ width: "100%", flexGrow: 1, overflow: "hidden", cursor: "grab" }}
            >
              <div ref={ref} />
            </TransformComponent>
          </>
        </TransformWrapper>
      )}
    </Box>
  );
}
