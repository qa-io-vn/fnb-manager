import * as matchers from "@testing-library/jest-dom/matchers";
import type {} from "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, expect } from "vitest";

// Pages and providers load their modules lazily; a cold module costs a transform in the test runner, which on a
// loaded or cold machine passes Testing Library's default one second (the settings source provider failed 2 of 3 cold
// runs, #341). Waits are generous, as in the customer app; a wait that succeeds still returns at once.
configure({ asyncUtilTimeout: 10_000 });

// The matchers go on this file's own `expect`. The
// "@testing-library/jest-dom/vitest" entry imports vitest through jest-dom's own
// pnpm link instead; on Windows (where that link is a junction) every
// `await expect(promise).rejects.toThrow("…")` then failed with "expected
// [Function] to throw … but got ''", while Linux CI passed.
expect.extend(matchers);

afterEach(() => {
	cleanup();
});
