# Umami reference and adaptations

Hachime's visit sequence reports, mixed page/event funnels, and static event-label tracker compatibility reference and adapt Umami's event/report model and tracker interaction design. Hachime implements its own bounded MySQL storage, project authentication, session sequencing, privacy normalization and report calculations.

Upstream: https://github.com/umami-software/umami

Reviewed commit: `ca661c7057984aa98ed4f7083d84dae2f65bfcb0`

Reviewed source: `src/tracker/index.ts`, `src/queries/sql/reports/getJourney.ts`, `src/queries/sql/reports/getFunnel.ts`.

## MIT License

Copyright (c) 2022 Umami Software, Inc. <hello@umami.is>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
