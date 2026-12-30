# Editing a ZM1 patch with an assistant

Start from a local copy of the graph, trace and instructions. Preserve provenance and the prior immutable package. Use original synthetic inputs. Describe the desired behavior as a pair of trace changes with an observable audio, event or LED result.

1. Read [the contract](../contracts/ZM1.md), [SDK](README.md) and [operator list](operators.md). Keep stable parameter IDs and bump the program version for publication.
2. Edit only declarative graph records and metadata. Reindex all downstream edges after inserting a node. Never insert executable content, paths or remote data sources. Connect feedback only through the first delay or previous input.
3. Keep dry output and MIDI disabled until explicitly enabled locally. Include a stop with time for all outgoing releases. Specify simulated data in the author notes.
4. Run validate, test, dev and pack. Review the rendered preview, the two traces, peak, frame and MIDI fingerprints, and resource costs. Reject stuck notes, drops, silent test signals or unexplained differences. Rebuild the inventory whenever source or notes change.
5. For unsupported operations, provide K a tiny failing graph, expected trace, proposed bounds and compatibility rationale. Wait for an independently reviewed additive PR before relying on new behavior.
