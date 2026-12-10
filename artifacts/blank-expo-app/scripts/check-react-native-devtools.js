const { createRequire } = require("node:module");

async function main() {
  let launcher;

  try {
    // Resolve through Expo CLI so pnpm's isolated dependency layout is respected.
    const expoCliRequire = createRequire(require.resolve("expo/bin/cli"));
    launcher = expoCliRequire("@react-native/debugger-shell");
  } catch (error) {
    fail(
      `Could not load Expo's React Native DevTools launcher: ${error.message}\n` +
        "Check that the Expo CLI and React Native DevTools dependencies are installed.",
    );
    return;
  }

  if (typeof launcher.unstable_prepareDebuggerShell !== "function") {
    fail(
      "Expo's React Native DevTools launcher no longer exposes its startup check. " +
        "Update this smoke check for the installed Expo/React Native versions.",
    );
    return;
  }

  let result;
  try {
    // This fetches the desktop binary when needed and runs its --version check,
    // which catches native loader errors without starting Metro or a UI window.
    result = await launcher.unstable_prepareDebuggerShell();
  } catch (error) {
    fail(`The React Native DevTools launcher threw an error: ${error.message}`);
    return;
  }

  if (result.code === "success") {
    console.log("React Native DevTools launcher started successfully.");
    return;
  }

  const details = [result.humanReadableMessage, result.verboseInfo]
    .filter(Boolean)
    .join("\n");
  const missingLibrary = details.match(
    /error while loading shared libraries:\s*([^\s:]+)/i,
  );

  if (missingLibrary) {
    fail(
      `React Native DevTools is missing the shared library ${missingLibrary[1]}.\n` +
        "Add the system package that provides this library to the workspace, then rerun " +
        "`pnpm --filter @workspace/blank-expo-app check:devtools`.",
      details,
    );
    return;
  }

  fail(
    "React Native DevTools failed its startup check. Review the launcher output below; " +
      "it may indicate a missing shared library, unsupported platform, or download issue.",
    details,
  );
}

function fail(message, details) {
  console.error(message);
  if (details) {
    console.error(details);
  }
  process.exitCode = 1;
}

main().catch((error) => {
  fail(`React Native DevTools smoke check failed unexpectedly: ${error.message}`);
});