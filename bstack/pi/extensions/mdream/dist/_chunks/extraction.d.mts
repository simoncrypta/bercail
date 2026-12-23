import { ElementNode, PluginSetup, PluginState, TransformPlugin } from "./types.mjs";
/**
 * Create a plugin with type-safe hook definitions.
 * Pass a setup function when the plugin keeps per-document state: each
 * conversion calls it to create fresh hooks.
 */
export declare function createPlugin(plugin: TransformPlugin): TransformPlugin;
export declare function createPlugin(setup: PluginSetup): PluginSetup;
export interface ExtractedElement extends ElementNode {
  textContent: string;
}
type ExtractionCallback = (element: ExtractedElement, state: PluginState) => void;
/** Extract matching elements through the composable JavaScript plugin interface. */
export declare function extractionPlugin(selectors: Record<string, ExtractionCallback>): PluginSetup;
export {};