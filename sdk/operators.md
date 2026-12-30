# ZM1 1.0.0 coverage

The parity suite executes one fixture per mode on both CPU and WASM. Each catalog row names its required fixture groups. These vectors exercise building blocks. Individual factory graphs and behavioral checks belong to their respective packs.

| Opcode | Name | Input → output | Modes in numeric order |
|---|---|---|---|
| 1 | cv |  → ce | A-P |
| 2 | stereo |  → aa | codec |
| 3 | encoder |  → ce | I II |
| 4 | transport |  → ec | beat run |
| 5 | midi |  → m | events |
| 6 | voice | m → cce | last oldest lowest |
| 7 | midiOut | ecc → m | note cc bend pressure clock |
| 8 | send | m →  | port |
| 9 | param |  → c | index |
| 10 | const |  → c | value |
| 11 | math | cc → c | add sub mul div min max pow mod atan2 hypot |
| 12 | curve | c → c | exp log sin cos abs floor round slew clamp fold |
| 13 | logic | cc → ce | gt lt eq and or xor hysteresis cross |
| 14 | hold | ce → c | sample toggle integrate count interval |
| 15 | select | ccc → c | switch mix |
| 16 | events | ee → e | merge choke reset |
| 17 | clock | ecc → ec | divide multiply euclid ratchet internal |
| 18 | sequence | ec → ce | step random walk arpeggio bounce |
| 19 | noise | e → ac | white pink uniform |
| 20 | osc | ccca → a | sine saw pulse triangle modal |
| 21 | drum | ecc → a | membrane rim clap metal click pluck |
| 22 | env | ecc → c | attackDecay gate follow charge |
| 23 | signal | c → a | hold linear |
| 24 | gain | ac → a | multiply pan |
| 25 | combine | aa → a | add multiply subtract |
| 26 | shape | acc → a | soft fold clip memory bitcrush |
| 27 | filter | acc → a | low high band notch allpass shelf resonator |
| 28 | delay | ac → a | tap linear |
| 29 | record | aee → b | loop freeze |
| 30 | grain | bcec → ac | forward reverse window |
| 31 | asset |  → b | slot |
| 32 | sample | becc → ac | oneShot loop scrub slice |
| 33 | analyse | aa → cc | rms peak correlation period crossings scope |
| 34 | fft | a → cc | band flux centroid |
| 35 | dynamics | acc → a | limit expand |
| 36 | out | aa →  | stereo |
| 37 | field | ecc → ce | life wave voronoi scalar sand |
| 38 | particle | ecc → ce | ballistic walk orbit |
| 39 | color | ccc → r | rgb hsv |
| 40 | geometry | ccccr → v | line rect ellipse triangle point |
| 41 | raster | ccr → v | pixel plot grid trail contour blit |
| 42 | layer | vv → v | over add mirror |
| 43 | display | v →  | frame |
| 44 | silence |  → a | zero |
| 45 | idle |  → e | none |
| 46 | midiValue | m → cce | cc bend pressure tick transport polyPressure program |
| 47 | schedule | ecc → e | delay length probability repeat |
| 48 | previous | c → c | sample |
| 49 | control | a → c | sample rms peak |
| 50 | lfo | ec → c | sine triangle saw pulse |
| 51 | position | b → c | frames rate channels |
| 52 | state | e → c | held count velocity polarity |

| ID and program | Test groups |
|---|---|
| 001 Tideglass | analyse filter geometry |
| 002 Orbit Kit | drum clock raster |
| 003 Prism Fold | shape geometry |
| 004 Rain Keys | voice filter particle |
| 005 Phase Portrait | combine analyse raster |
| 006 Relay Garden | hold midiOut geometry |
| 007 Clock Weave | clock osc geometry |
| 008 Dust Lantern | noise env filter particle |
| 009 Pocket Tape | asset sample raster |
| 010 Night Ferry | osc filter geometry |
| 011 Skin Map | drum shape field |
| 012 Bristle | noise delay raster |
| 013 Alloy | drum events geometry |
| 014 Switchyard | drum hold geometry |
| 015 Ratchet Lens | clock sequence geometry |
| 016 Tailor | hold env raster |
| 017 Salt Clap | sequence drum particle |
| 018 Twin Rotor | clock drum particle |
| 019 Gravity Well | sequence drum particle |
| 020 Odd Loom | clock drum raster |
| 021 Reed Bank | voice osc filter geometry |
| 022 Tuning Forks | filter osc geometry |
| 023 Strata | voice osc raster |
| 024 Thread Bass | voice curve filter geometry |
| 025 Cross FM | osc midi geometry |
| 026 Hollow Pipe | delay noise raster |
| 027 Glass Cluster | sequence filter geometry |
| 028 Choir Drift | filter analyse geometry |
| 029 Vector Field | osc select field |
| 030 Charge | hold env geometry |
| 031 Harbor Echo | delay clock geometry |
| 032 Tape Bow | delay osc raster |
| 033 Chamber | delay filter raster |
| 034 Gate Hold | record grain raster |
| 035 Backtrail | record grain geometry |
| 036 Spring Nest | filter delay geometry |
| 037 Slice Ferry | record sequence grain raster |
| 038 Halo Pair | delay osc geometry |
| 039 Step Flange | delay clock geometry |
| 040 Duck Tunnel | delay env gain raster |
| 041 Ribbon VCA | gain geometry |
| 042 Cinder Drive | env shape particle |
| 043 Filter Fan | filter analyse geometry |
| 044 Ring Bell | combine raster |
| 045 Tilt Shelf | filter fft geometry |
| 046 Twin Peaks | filter geometry |
| 047 Bit Mosaic | shape raster |
| 048 Shadow Gate | logic dynamics geometry |
| 049 Split Rail | filter geometry |
| 050 Magnetic Loop | shape raster |
| 051 Scope Trace | analyse raster |
| 052 Bin Garden | fft filter raster |
| 053 Correlation Compass | analyse combine geometry |
| 054 Peak Vault | dynamics analyse geometry |
| 055 Pulse Ruler | hold osc geometry |
| 056 Drift Tuner | analyse osc geometry |
| 057 Flux Watch | fft drum raster |
| 058 Lissajous Room | osc gain geometry |
| 059 Zero Party | analyse grain raster |
| 060 Envelope Atlas | env filter raster |
| 061 Branch Notes | midiOut voice geometry |
| 062 Bend Rail | midiOut osc raster |
| 063 Pressure Lake | midi filter field |
| 064 CC Swarm | midiOut osc particle |
| 065 Wheel Mirror | midi gain layer |
| 066 Note Window | voice midiOut raster |
| 067 Stack Counter | voice clock raster |
| 068 Accent Relay | hold midiOut noise geometry |
| 069 Beat Divider | midi clock drum geometry |
| 070 Interval Prism | math midiOut geometry |
| 071 Voronoi Clicks | field logic filter raster |
| 072 Stripe Engine | logic noise raster |
| 073 Life Patch | field filter raster |
| 074 Walker | sequence grain raster |
| 075 Sandfall | particle drum field |
| 076 Maze Runner | sequence osc raster |
| 077 Orbit Gates | particle env geometry |
| 078 Ripples | field noise raster |
| 079 Isoline | field filter raster |
| 080 Origami | curve osc layer |
| 081 Cue Grid | asset sample raster |
| 082 Mirror Take | sample env geometry |
| 083 Window Dust | grain particle |
| 084 Sieve | sample dynamics raster |
| 085 Pendulum | sample geometry |
| 086 Stitch | asset sample raster |
| 087 Foldback | voice sample filter geometry |
| 088 Tape Stop | curve sample gain geometry |
| 089 Stereo Postcard | sample raster |
| 090 Memory Tiles | record clock raster |
| 091 Duplex | gain drum geometry |
| 092 Pulse Choir | clock voice raster |
| 093 Burst Loom | sequence drum geometry |
| 094 Spectral Freeze | fft hold noise raster |
| 095 Meter Dub | analyse delay particle |
| 096 Echo Keys | voice delay geometry |
| 097 Transient Bloom | analyse osc geometry |
| 098 Scene Morph | filter osc layer |
| 099 Drum Canvas | drum events raster |
| 100 Glass Conductor | clock midi delay raster |
