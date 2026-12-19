# Change Log

All notable changes to Crumbs will be documented here.

## [Unreleased]

### Added

- Wireshark profile picker: **Crumbs: Select Wireshark Profile** command, a profile button in the frame list footer, and a **Choose profile** action on profile errors. Accepting a profile applies it to the active pane only and restarts it once; an item's star button changes the default profile (`crumbs.profile`) while keeping the picker open. Profiles are discovered with the new `crumbs.tshark` setting via `tshark -G profiles` on newer Wireshark versions, or by scanning the personal profiles folder on older ones.
- **Apply as Column**: right-click a field in the frame tree to append it as a column to the active pane's frame list. Columns are titled with the readable field name from Wireshark's field registry and marked as temporary (italic, with a tooltip); they last until the pane is closed. Your column arrangement survives reloads and filters without matches, and is scoped to the profile it was made in (see the column header menu entry).
- **Column header menu**: right-click a column header in the frame list for a VS Code-style context menu — **Remove Column** for temporary columns, **Hide Column** for profile columns, **Rename Column** to change a column's title, and **Reset Columns** to restore the profile's layout. A warning icon in the footer next to the profile button flags modified layouts — hidden columns, temporary additions, renamed titles, and drag arrangements — and clicking it opens a menu with **Reset Columns** (restore the profile's columns in the profile's order) and **Apply to Wireshark Profile**; both options are also offered in the column header menu while the layout is modified. Applying writes the pane's column set in your arranged order — profile columns minus hidden ones, plus temporary additions as custom columns — to the profile's preferences file and restarts the pane's session, so the frame list reloads from the profile: additions become regular columns, the indicator clears, and the active filter is re-applied. Column changes are scoped to the profile they were made in: they survive retries, switching profiles parks them instead of leaking them into the new profile's layout, and switching back restores them.
- **Rename Column**: right-click a column header and choose **Rename Column** to change its displayed title via a native input box. Renames are per-pane overrides like hiding and reordering — they flag the layout as modified, are scoped to their profile like the other column changes, are cleared by **Reset Columns**, and are written to the profile's preferences file on **Apply to Wireshark Profile**.
- **Apply as filter from the packet list**: right-click a packet cell for **Apply as filter ›** and **Prepare as filter ›** submenus mirroring the tree view's operations. Cells resolve against the frame's protocol tree — the same source Wireshark's GUI uses — so filters use the field's raw value even when the column shows a resolved or formatted display: a MAC column displaying a vendor name filters by the raw address (`eth.src == 66:77:88:99:aa:bb`), the Source column resolves per frame to `ip.src`, `ipv6.src`, or `eth.src`, Protocol filters by the frame's highest-layer protocol, and custom or temporary columns use their field reference at the column's occurrence. Time columns filter by their exact timestamp. Columns whose field is absent from the frame are reported as errors instead of applying silently.

### Changed

- Each editor pane now runs its own sharkd session (`CaptureSession`) instead of sharing one per file, so split panes of the same capture keep independent loads, filters, and profile choices. The tradeoff is one sharkd process per pane.
- Removed the `crumbs.frameList.columns` setting. Frame list columns now come from the active Wireshark profile via sharkd's `status` RPC, so each profile can have its own column layout. Customize columns in Wireshark (Edit → Preferences → Columns).
- Switching profiles keeps the active display filter, re-applied against the new profile's session.
- The filter history popup aligns to the right, below its toolbar button, instead of overlapping the completion suggestions.

### Fixed

- Profiles that reuse one column format for several columns (for example two "%m" columns) broke per-pane column changes: hiding, renaming, or reordering one column affected every column sharing the format, and could leave the frame list with no columns at all. Column keys now disambiguate repeats with an occurrence suffix ("%m", "%m#2"), so each column is addressed individually.

## [1.3.2] - 2026-11-17

Display filters are back, this time right above the packet list 😎. The rewrite also gets some much-needed polish for the Tree and Hex views, better Windows support, and a refreshed look.

### Added

- Display filter bar with validation while typing. Press Enter or Apply when ready; each editor pane has its own filter and shows the number of matching packets.
- Auto completion for protocols, fields, operators, and values observed in the capture.
- History for the 20 most recently applied filters, shared across captures in the local VS Code profile.
- "Apply as filter" and "Prepare as filter" menus in the Tree view, including negation and AND / OR / AND NOT / OR NOT combinations.
- Automatic detection of standard Wireshark installations on Windows. Custom sharkd paths are still supported.
- Capture error pages with useful hints, settings, retry, logs, and expandable technical details. The Tree and Hex views now have proper welcome screens too.
- A small demo capture with 37 synthetic packets, a few networking jokes, and a nod to when the original Crumbs started.
- A short feature GIF and a still screenshot for the README, with scripts to regenerate the capture and recording.
- MIT license and Marketplace metadata.
- Unit, component, and browser regression tests, plus integration tests using real VS Code and sharkd.
- Improved output log to better be able to debug issues.
- Add vim navigation keybindings (h/j/k/l) for navigating the frame list.

### Changed

- Refactored the Hex view to render only visible rows and avoid unnecessary re-rendering on hover. Protocol tree items, byte lookups, and filter suggestions are cached too.
- Improved Hex spacing and grouping, aligned it with the Tree view, and made layout settings update immediately.
- Packet colors now use matching VS Code theme colors on hover and selection, so text and selections stay readable.
- Refreshed the extension icon while keeping the original C and colors. Empty states and errors now have their own subtle icons.
- Aligned the filter bar, auto completion, and history controls with the VS Code UI. Removed redundant labels and the clear-input button.
- Disabled text selection on interface elements and removed the unused context menus from the Frame List and Hex view.
- Reworked the README to focus on features and usage, with a short development introduction and a separate development guide.
- Updated runtime and build dependencies, removed unused packages, and restricted webview scripts with a content security policy.

### Fixed

- Sharkd startup on older versions such as 3.6.2 by using explicit console mode for the default configuration and removing the unsupported `--foreground` option.
- Opening captures on installations without named Wireshark profiles. The profile setting now defaults to empty; startup errors retain profile diagnostics and explain how to use the default configuration.
- Opening captures with sharkd versions that reject a zero skip value on the first page.
- Windows capture paths and duplicate initialization when opening the same capture in split editors.
- Sharkd startup and cleanup: share the startup handshake, reject pending requests on process failures, and close sessions when they are no longer needed.
- Stale packet and filter responses overwriting newer selections or results. Packet selection is kept per editor, and repeated packet requests are deduplicated.
- Byte selection finding the wrong protocol field, old highlights remaining after changing packets, and selected fields not scrolling into view.
- Generated fields and reassembled data highlighting unrelated bytes in the captured frame.
- Hex wrapping and scrolling calculations ignoring padding, and invalid layout settings causing problems.
- Packet numbers, column labels, leading zeros, and numeric precision being lost in the Frame List.
- Auto completion not continuing immediately after inserting an operator.
- Double borders between adjacent selected packet rows, and selections becoming hard to see when focus moves to another view.
- The Tree welcome screen not matching the Hex welcome screen.
- F5 debugging now builds reliably without an extra task-matcher extension, with source maps and type checks for extension and webview code.
- Keep selected item visible on keyboard navigation.
- Vim style navigation also in column headers.

## [1.0.0]

Initial rewrite.

## [0.1.6] - 2022-02-03

The possiblity to do display filters is now finally here. It features auto completion of fields and validation of the filter.
Also introduced new issues like an complete abuse of the vscode context, which of course want to fix :)).

### Fixed

- Support for Sharkd (Wireshark) >3.6.0 ... I f***ed up.

### Added

- DISPLAY FILTERS! Via a new command "Crumbs: Apply Display Filter to Last Active Trace File".

## [0.1.5] - 2022-01-17

### Fixed

- Support for Sharkd (Wireshark) 3.6.0

## [0.1.4] - 2021-11-05

Finally a fully functional Hex View - with selection and settings. Next up will be (FINALLY) the option to set display filters.

### Added

- MacOS "Getting Started" instructions. Revived my old Macbook. Works as expected 😁.
- Option to disable rowWrapping in the new FrameHex view.
- Selecting a field in the FrameTree now selects the bytes in the FrameHex View and vice versa.

### Changed

- Disabled the contextmenu on the FrameList. The context menu is an "Enterprise" feature of AGGrid and I can therefore not make use of it properly.
- Text of the recently introduced "Open Last Active Trace File in Wireshark" feature now better describes what it does.
- Refactored FrameHex view to make it more configurable.

## [0.1.3] - 2021-08-28

Some Quality updates and an initial Hex View 🎉. In the future this new Hex View should idealy be able to focus things in the Tree View and vice versa and live in more crumbled places too.

### Added

- New "Open Last Active Trace File in Wireshark" Command. For situations where Crumbs isn't enough.
- New Severity indication in the Frame Explorer. Makes it easier to find "Expert Infos".
- Initial Hex View.

## [0.1.2] - 2021-07-03

### Changed

- Pressing enter doesn't automatically focus the Frame Tree Explorer anymore. This anoyed me...

### Fixed

- Sharkd should no longer crash when changing settings.

## [0.1.1] - 2021-05-24

React Rewrite 😎. This will make it easier to build upon in the future.

### Added

- Possiblity to pin columns.
- Automatically reload the Frame List if the configuration changes.

## [0.1.0] - 2021-03-01

This is a preview release for me to test the concept.

### Added

- Open packet traces in vscode.
- View the details of the most recently selected packet in a panel view.
