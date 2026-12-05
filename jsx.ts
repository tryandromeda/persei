// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Preact-backed server-side rendering and island markers for the web framework.

import { Fragment, h as preactH, type VNode as PreactVNode } from "https://esm.sh/preact@10.29.8";
import { render as preactRenderToString } from "https://esm.sh/preact-render-to-string@6.8.3?deps=preact@10.29.8";

const LEGACY_FRAGMENT = "andromeda:fragment";

export type VNode = PreactVNode<any>;

/** Build a Preact vnode without JSX syntax. */
export function h<P extends object = Record<string, unknown>>(
  type: string | ((props: P) => unknown),
  props: P = {} as P,
): VNode {
  return preactH(type as string, props);
}

export function isVNode(value: unknown): value is VNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "props" in value
  );
}

const wrappedComponents = new WeakMap<Function, (props: Record<string, unknown>) => unknown>();

function wrapComponent(fn: (props: Record<string, unknown>) => unknown) {
  let wrapped = wrappedComponents.get(fn);
  if (!wrapped) {
    wrapped = (props: Record<string, unknown>) => normalizeVNode(fn(props));
    wrappedComponents.set(fn, wrapped);
  }
  return wrapped;
}

// Convert legacy andromeda:jsx plain vnodes into Preact vnodes when an app
// has not set runtime.jsx_import_source to "preact".
function normalizeVNode(node: unknown): unknown {
  if (node === null || node === undefined || typeof node === "boolean") {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map(normalizeVNode);
  }
  if (!isVNode(node)) {
    return node;
  }
  // Preact vnodes set constructor to undefined.
  if (node.constructor === undefined) {
    return node;
  }
  const raw = node as unknown as {
    type: unknown;
    props?: Record<string, unknown>;
    key?: unknown;
  };
  let nextType: unknown = raw.type === LEGACY_FRAGMENT ? Fragment : raw.type;
  if (typeof nextType === "function") {
    nextType = wrapComponent(nextType as (props: Record<string, unknown>) => unknown);
  }
  const props: Record<string, unknown> = { ...(raw.props ?? {}) };
  if (raw.key !== undefined && raw.key !== null) {
    props.key = raw.key;
  }
  if ("children" in props) {
    props.children = normalizeVNode(props.children);
  }
  return preactH(nextType as string, props);
}

/** Render a Preact vnode tree to an HTML string. */
export function renderToString(vnode: unknown): string {
  if (vnode === null || vnode === undefined || typeof vnode === "boolean") {
    return "";
  }
  const normalized = normalizeVNode(vnode);
  return preactRenderToString(normalized as PreactVNode);
}

/**
 * Mark a component as an island, hydrated in the browser by Preact via ./client-runtime.js.
 * `src` is the URL of its `andromeda bundle` output.
 */
export function island<P extends Record<string, unknown>>(
  component: (props: P) => unknown,
  options: { src: string },
): (props: P) => VNode {
  const safeComponent = wrapComponent(
    component as (props: Record<string, unknown>) => unknown,
  );
  return function IslandWrapper(props: P): VNode {
    const propsJson = JSON.stringify(props ?? {});
    return preactH(
      "div",
      {
        "data-island-src": options.src,
        "data-props": propsJson,
      },
      preactH(safeComponent as (p: Record<string, unknown>) => PreactVNode, props),
    );
  };
}
