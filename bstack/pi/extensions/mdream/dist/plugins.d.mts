import { PluginSetup, TransformPlugin } from "./_chunks/types.mjs";
import { ExtractedElement, createPlugin, extractionPlugin } from "./_chunks/extraction.mjs";
/**
 * Plugin that filters nodes based on CSS selectors.
 * Allows including or excluding nodes based on selectors.
 *
 * @example
 * // Include only heading elements and their children
 * filterPlugin({ include: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] })
 *
 * @example
 * // Exclude navigation, sidebar, and footer
 * filterPlugin({ exclude: ['nav', '#sidebar', '.footer'] })
 */
export declare function filterPlugin(options?: {
  /** CSS selectors or tag names for elements to include (all others will be excluded) */
  include?: string[];
  /** CSS selectors or tag names for elements to exclude */
  exclude?: string[];
  /** Whether to also process the children of matching elements */
  processChildren?: boolean;
}): TransformPlugin;
interface FrontmatterPluginOptions {
  /** Additional frontmatter fields to include */
  additionalFields?: Record<string, string>;
  /** Meta tag names to extract (beyond the standard ones) */
  metaFields?: string[];
  /** Receive structured frontmatter once the document is converted. */
  onExtract?: (frontmatter: Record<string, string>) => void;
}
/**
 * A plugin that manages frontmatter generation from HTML head elements
 * Extracts metadata from meta tags and title and generates YAML frontmatter
 */
export declare function frontmatterPlugin(options?: FrontmatterPluginOptions): PluginSetup;
/**
 * Plugin that isolates main content using the following priority order:
 * 1. If an explicit <main> element exists (within 5 depth levels), use its content exclusively
 * 2. Otherwise, find content between the first header tag (h1-h6) and first footer
 * 3. If footer is within 5 levels of nesting from the header, use it as the end boundary
 * 4. Exclude all content before the start marker and after the end marker
 *
 * @example
 * ```html
 * <body>
 *   <nav>Navigation (excluded)</nav>
 *   <main>
 *     <h1>Main Title (included)</h1>
 *     <p>Main content (included)</p>
 *   </main>
 *   <footer>Footer (excluded)</footer>
 * </body>
 * ```
 *
 * @example
 * ```html
 * <body>
 *   <nav>Navigation (excluded)</nav>
 *   <h1>Main Title (included)</h1>
 *   <p>Main content (included)</p>
 *   <footer>Footer (excluded)</footer>
 * </body>
 * ```
 */
export declare function isolateMainPlugin(): PluginSetup;
/**
 * Creates a plugin that adds Tailwind class processing
 */
export declare function tailwindPlugin(): TransformPlugin;
export { type ExtractedElement, type FrontmatterPluginOptions, createPlugin, extractionPlugin };