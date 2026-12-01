import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveFabricFsPath } from "./fabric-paths";

test("leaves non-Windows hosts unchanged", () => {
  assert.equal(
    resolveFabricFsPath("/home/hp/fabric/cert.pem", "linux"),
    "/home/hp/fabric/cert.pem",
  );
});

test("maps WSL home paths for Windows Node", () => {
  assert.equal(
    resolveFabricFsPath("/home/hp/project/fabric/cert.pem", "win32"),
    "\\\\wsl$\\Ubuntu\\home\\hp\\project\\fabric\\cert.pem",
  );
});

test("repairs mangled C:\\home\\... paths", () => {
  assert.equal(
    resolveFabricFsPath("C:\\home\\hp\\project\\fabric\\cert.pem", "win32"),
    "\\\\wsl$\\Ubuntu\\home\\hp\\project\\fabric\\cert.pem",
  );
});

test("keeps existing WSL UNC paths", () => {
  const unc = "\\\\wsl$\\Ubuntu\\home\\hp\\fabric\\cert.pem";
  assert.equal(resolveFabricFsPath(unc, "win32"), unc);
});
