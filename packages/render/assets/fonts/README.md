# Bundled canvas chrome font

`SourceSans3-Regular.ttf.woff2` is the font the renderer uses for canvas chrome (artboard titles now, size and
distance labels later). See [ADR 0007](../../../../docs/adr/0007-render-artboard-titles-font.md).

|                   |                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Font              | Source Sans 3 Regular (400), TrueType-flavored WOFF2, unmodified                                                                                    |
| Upstream          | Adobe, [adobe-fonts/source-sans](https://github.com/adobe-fonts/source-sans), release 3.052                                                         |
| Source            | npm `source-sans@3.52.0`, `https://registry.npmjs.org/source-sans/-/source-sans-3.52.0.tgz`, file `package/WOFF2/TTF/SourceSans3-Regular.ttf.woff2` |
| Tarball integrity | `sha512-xsm7qlMI/JwxwNdp6pvpR6l+aZjn90fzOzoeUz/qoohIYbKbDwQNRIz5/ItYs7/hvqLirQNUoDFGXSVA3TU9tw==`                                                   |
| File SHA-256      | `53492fb3a0def77354f166a55d09b63a10855e91c206c7620a81cf56e97f8ec3` (109,632 bytes)                                                                  |
| License           | SIL Open Font License 1.1, Reserved Font Name "Source" ([`OFL.txt`](OFL.txt), the package's `LICENSE.md` verbatim)                                  |

The file is not subset or otherwise modified: under the OFL a modified font may not use the Reserved Font Name.
`OFL.txt` has to stay next to the font, and the font is listed in the third-party notices (#2, #61).

## Updating

1. Download the new `source-sans` tarball from the npm registry and check its `integrity` against
   `npm view source-sans@<version> dist.integrity`.
2. Copy `package/WOFF2/TTF/SourceSans3-Regular.ttf.woff2` and `package/LICENSE.md` (as `OFL.txt`) here.
3. Update this table and `FONT_SHA256` in `src/canvaskit/chrome-font.test.ts`.
4. Run `pnpm goldens:update`, check the changed title goldens by eye, and ask for a Security review of the new file.
