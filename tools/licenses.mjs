import { execFileSync } from "node:child_process";
const groups = JSON.parse(
  execFileSync("corepack", ["pnpm", "licenses", "list", "--json"], {
    encoding: "utf8",
  }),
);
console.log("Package\tVersion\tDeclared license");
console.log(
  Object.entries(groups)
    .flatMap(([license, items]) =>
      items.flatMap(({ name, versions }) =>
        versions.map((v) => [name, v, license].join("\t")),
      ),
    )
    .sort()
    .join("\n"),
);
