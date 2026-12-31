# Change Log

All notable changes to the **Markdown to PDF (with Mermaid & Math)** extension will be documented in this file.

## [Unreleased]

### Added
- Export page with all options and a preview of the PDF pages.
- Page headers and footers.
- Syntax highlighting for fenced code blocks.

### Fixed
- `$` signs inside fenced code blocks are no longer treated as math.
- KaTeX equations and Mermaid labels lost their inline styles in the export panel.

### Changed
- Updated Mermaid to 12.4.1 and DOMPurify to 3.5.3.
- `<style>` blocks inside Markdown files are ignored.

## [1.0.1] - 2026-08-19

### Improved
- 📐 Fixed mathematical formula rendering in PDF captures by switching KaTeX to HTML output mode and embedding font styles.
- 🛡️ Safe DOM placeholder substitution avoiding regex special token replacement collisions (`$`, `'`, `%`).
- 🎨 Updated official extension icon and banner assets.
- 🏷️ Updated author and copyright metadata to `codewithgod`.

## [1.0.0] - 2026-08-19

### Initial Release
- 🚀 Standalone, local-first Markdown to PDF compilation engine.
- 📊 Native Mermaid rendering for 12+ diagram types (Flowcharts, Sequence, Class, ER, State, Gantt, Git Graph, Mindmap, Pie, C4).
- 📐 KaTeX LaTeX mathematical equation support for both inline (`$...$`) and block (`$$...$$`) math.
- 🖼️ Automatic local image base64 resolution and inlining.
- 📄 Intelligent A4/Letter page height calculation and smart pagination without breaking headers.
- 🎨 Configurable Mermaid rendering themes and PDF settings.
- 🖱️ Triple-point VS Code integration: File Explorer context menu, Editor title button, and Command Palette.
