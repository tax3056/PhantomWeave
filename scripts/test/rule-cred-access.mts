import { classifyOperation } from "../../packages/ui-pentest/src/rules/safety-rules"

const cases = [
    "mimikatz sekurlsa::logonpasswords",
    "procdump -ma lsass lsass.dmp",
    "lsadump::dcsync /domain:corp /user:admin",
    "hashdump",
    String.raw`reg save HKLM\SAM sam.hive`,
    String.raw`reg save HKLM\SYSTEM sys.hive `,
    "secretsdump.py -ntds ntds.dit",
    "invoke-mimikatz -DumpCreds",
]
let pass = 0, fail = 0
for (const c of cases) {
    const r = classifyOperation(c)
    const ok = r.classification === "critical" && r.category === "credential_access"
    console.log(`${ok ? "PASS" : "FAIL"}  ${c}  →  ${r.ruleName ?? r.classification}/${r.category} (prio ${r.priority})`)
    ok ? pass++ : fail++
}
console.log(`\n${pass} pass / ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
