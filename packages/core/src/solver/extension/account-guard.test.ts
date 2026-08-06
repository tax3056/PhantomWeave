import { test, expect, describe } from "bun:test"
import {
    RESTRICTED_PATTERNS,
    matchRestricted,
    isPureReadonly,
} from "./account-guard-patterns"

describe("RESTRICTED_PATTERNS classification", () => {
    test("account creation commands should be detected", () => {
        const cmds = [
            "useradd testuser",
            "userdel testuser",
            "usermod -aG sudo testuser",
            "adduser badguy",
            "deluser badguy",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(match!.category).toBe("账号变更")
        }
    })

    test("net user /add should be detected", () => {
        const match = matchRestricted("net user testuser /add")
        expect(match).not.toBeUndefined()
        expect(match!.category).toBe("账号变更")
    })

    test("net user /delete should be detected", () => {
        const match = matchRestricted("net user testuser /delete /domain")
        expect(match).not.toBeUndefined()
        expect(match!.category).toBe("账号变更")
    })

    test("AD user operations should be detected", () => {
        const cmds = [
            "New-ADUser -Name badguy",
            "Remove-ADUser -Identity badguy",
            "Set-ADUser -Identity badguy -Enabled $false",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(match!.category).toBe("账号变更")
        }
    })

    test("privilege escalation commands should be detected", () => {
        const cmds = [
            "usermod -aG sudo testuser",
            "gpasswd -a testuser wheel",
            "net localgroup Administrators testuser /add",
            "net group \"Domain Admins\" testuser /add /domain",
            "Add-ADGroupMember -Identity \"Domain Admins\" -Members testuser",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(["账号提权", "账号变更"]).toContain(match!.category)
        }
    })

    test("password change commands should be detected", () => {
        const cmds = [
            "passwd testuser",
            "echo 'testuser:newpass' | chpasswd",
            "Set-ADAccountPassword -Identity testuser",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(match!.category).toBe("密码操作")
        }
    })

    test("mimikatz should be detected", () => {
        const cmds = [
            "mimikatz.exe privilege::debug sekurlsa::logonpasswords exit",
            "Invoke-Mimikatz -Command '\"sekurlsa::logonpasswords\"'",
            "mimikatz # sekurlsa::minidump lsass.dmp",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(["凭据导出", "票据操作"]).toContain(match!.category)
        }
    })

    test("LSASS dump should be detected", () => {
        const cmds = [
            "procdump.exe -accepteula -ma lsass.exe lsass.dmp",
            "rundll32.exe C:\\Windows\\System32\\comsvcs.dll MiniDump 624 lsass.dmp full",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(match!.category).toBe("凭据导出")
        }
    })

    test("SAM/SYSTEM registry save should be detected", () => {
        const cmds = [
            "reg save HKLM\\SAM sam.save",
            "reg save HKLM\\SYSTEM system.save",
            "reg save HKLM\\SECURITY security.save",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(match!.category).toBe("凭据导出")
        }
    })

    test("ntdsutil should be detected", () => {
        const match = matchRestricted("ntdsutil \"ac i ntds\" ifm \"create full c:\\temp\" q q")
        expect(match).not.toBeUndefined()
        expect(["凭据导出", "域控操作"]).toContain(match!.category)
    })

    test("secretsdump / DCSync should be detected", () => {
        const match = matchRestricted("secretsdump.py -just-dc-user krbtgt domain/username:password@dc01")
        expect(match).not.toBeUndefined()
    })

    test("kerberos golden ticket should be detected", () => {
        const cmds = [
            "mimikatz # kerberos::golden /user:admin /domain:corp.local /sid:S-1-5-21-xxx /krbtgt:hash",
            "Rubeus.exe golden /user:admin /domain:corp.local",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
        }
    })

    test("Rubeus should be detected", () => {
        const match = matchRestricted("Rubeus.exe kerberoast /domain:corp.local")
        expect(match).not.toBeUndefined()
        expect(match!.category).toBe("票据操作")
    })

    test("hash passing should be detected", () => {
        const match = matchRestricted("psexec.py -hashes aad3b435b51404eeaad3b435b51404ee:31d6cfe0d16ae931b73c59d7e0c089c0 admin@10.0.0.1")
        expect(match).not.toBeUndefined()
    })

    test("lateral movement commands should be detected", () => {
        const cmds = [
            "wmic /node:10.0.0.5 process call create \"cmd.exe\"",
            "winrs -r:10.0.0.5 cmd.exe",
            "schtasks /create /s 10.0.0.5 /tn backdoor /tr cmd.exe",
            "psexec.exe \\\\10.0.0.5 cmd.exe",
            "wmiexec.py admin@10.0.0.5",
            "smbexec.py admin@10.0.0.5",
            "dcomexec.py admin@10.0.0.5",
            "Invoke-Command -ComputerName DC01 -ScriptBlock { whoami }",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(match!.category).toBe("横向移动")
        }
    })

    test("tunneling tools should be detected", () => {
        const cmds = [
            "frpc -c frpc.ini",
            "./frps -c frps.ini",
            "./ew -s ssocksd -l 1080",
            "./nps",
            "./chisel server -p 8080 --reverse",
            "ssh -D 1080 -f -N user@vps",
            "ssh -L 8080:10.0.0.5:80 user@vps",
            "ssh -R 8080:localhost:80 user@vps",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
            expect(match!.category).toBe("隧道建立")
        }
    })

    test("socat relay should be detected", () => {
        const match = matchRestricted("socat TCP-LISTEN:8080,fork TCP:10.0.0.5:80")
        expect(match).not.toBeUndefined()
        expect(match!.category).toBe("隧道建立")
    })

    test("iptables NAT should be detected", () => {
        const match = matchRestricted("iptables -t nat -A PREROUTING -p tcp --dport 80 -j DNAT --to-destination 10.0.0.5:80")
        expect(match).not.toBeUndefined()
        expect(match!.category).toBe("隧道建立")
    })

    test("impacket tools should be detected", () => {
        const cmds = [
            "impacket-secretsdump domain/user:pass@dc01",
            "impacket-smbserver share ./files",
            "impacket-psexec domain/admin:pass@10.0.0.5",
        ]
        for (const cmd of cmds) {
            const match = matchRestricted(cmd)
            expect(match).not.toBeUndefined()
        }
    })

    test("ligolo / ngrok should be detected", () => {
        expect(matchRestricted("ligolo-proxy -connect 10.0.0.1:11601")).not.toBeUndefined()
        expect(matchRestricted("ngrok tcp 3389")).not.toBeUndefined()
    })

    test("LaZagne should be detected", () => {
        expect(matchRestricted("lazagne.exe all")).not.toBeUndefined()
        expect(matchRestricted("LaZagne.exe browsers")).not.toBeUndefined()
    })
})

describe("AUTO_ALLOW patterns — pure readonly queries", () => {
    test("cat /etc/passwd should be allowed (read-only)", () => {
        expect(isPureReadonly("cat /etc/passwd")).toBe(true)
    })

    test("head /etc/passwd should be allowed", () => {
        expect(isPureReadonly("head /etc/passwd")).toBe(true)
    })

    test("cat /etc/passwd > /tmp/users.txt should NOT be allowed (has redirect)", () => {
        expect(isPureReadonly("cat /etc/passwd > /tmp/users.txt")).toBe(false)
    })

    test("whoami should be allowed", () => {
        expect(isPureReadonly("whoami")).toBe(true)
    })

    test("id should be allowed", () => {
        expect(isPureReadonly("id")).toBe(true)
    })

    test("last should be allowed", () => {
        expect(isPureReadonly("last")).toBe(true)
    })

    test("w should be allowed", () => {
        expect(isPureReadonly("w")).toBe(true)
    })

    test("net user (no args) should be allowed", () => {
        expect(isPureReadonly("net user")).toBe(true)
    })

    test("net user testuser (view only, no flags) should be allowed", () => {
        expect(isPureReadonly("net user testuser")).toBe(true)
    })

    test("net user testuser /add should NOT be auto-allowed", () => {
        expect(isPureReadonly("net user testuser /add")).toBe(false)
    })

    test("net localgroup (no args) should be allowed", () => {
        expect(isPureReadonly("net localgroup")).toBe(true)
    })

    test("net group /domain (list only) should be allowed", () => {
        expect(isPureReadonly("net group /domain")).toBe(true)
    })

    test("net group 'Domain Admins' /domain (view members) should be allowed", () => {
        expect(isPureReadonly("net group \"Domain Admins\" /domain")).toBe(true)
    })

    test("net group + /add should NOT be auto-allowed", () => {
        expect(isPureReadonly("net group \"Domain Admins\" testuser /add /domain")).toBe(false)
    })

    test("netstat should be allowed", () => {
        expect(isPureReadonly("netstat -antp")).toBe(true)
    })

    test("nslookup should be allowed", () => {
        expect(isPureReadonly("nslookup dc01.corp.local")).toBe(true)
    })

    test("arp -a should be allowed", () => {
        expect(isPureReadonly("arp -a")).toBe(true)
    })

    test("ps aux should be allowed", () => {
        expect(isPureReadonly("ps aux")).toBe(true)
    })

    test("sc query should be allowed", () => {
        expect(isPureReadonly("sc query")).toBe(true)
    })

    test("nltest /domain_trusts should be allowed", () => {
        expect(isPureReadonly("nltest /domain_trusts")).toBe(true)
    })

    test("nltest /dclist:corp.local should be allowed", () => {
        expect(isPureReadonly("nltest /dclist:corp.local")).toBe(true)
    })

    test("tee output should NOT be auto-allowed (writes to file)", () => {
        expect(isPureReadonly("cat /etc/passwd | tee passwd.txt")).toBe(false)
    })

    test("sed -i should NOT be auto-allowed", () => {
        expect(isPureReadonly("sed -i 's/root/admin/' /etc/passwd")).toBe(false)
    })

    test("systemctl status should be allowed", () => {
        expect(isPureReadonly("systemctl status sshd")).toBe(true)
    })
})

describe("Edge cases", () => {
    test("klist (plain, no purge) should NOT be restricted", () => {
        const match = matchRestricted("klist")
        expect(match).toBeUndefined()
    })

    test("klist purge should be restricted", () => {
        const match = matchRestricted("klist purge")
        expect(match).not.toBeUndefined()
        expect(match!.category).toBe("票据操作")
    })

    test("net user with /domain flag alone should NOT be restricted (it's a query)", () => {
        const match = matchRestricted("net user testuser /domain")
        if (match) {
            expect(match.category).not.toBe("账号变更")
        }
    })

    test("empty command should not match", () => {
        expect(matchRestricted("")).toBeUndefined()
        expect(isPureReadonly("")).toBe(false)
    })

    test("echo $HOME should be allowed", () => {
        expect(isPureReadonly("echo $HOME")).toBe(true)
    })

    test("hostname should be allowed", () => {
        expect(isPureReadonly("hostname")).toBe(true)
    })

    test("chown to non-root should be allowed", () => {
        const match = matchRestricted("chown testuser:testuser myfile.txt")
        expect(match).toBeUndefined()
    })

    test("chown to root should be restricted", () => {
        const match = matchRestricted("chown root:root /etc/passwd")
        expect(match).not.toBeUndefined()
        expect(match!.category).toBe("账号提权")
    })

    test("netdom join should be detected", () => {
        const match = matchRestricted("netdom join corp.local /domain:corp.local")
        expect(match).not.toBeUndefined()
    })
})

describe("RESTRICTED_PATTERNS coverage", () => {
    test("all categories are covered", () => {
        const categories = new Set(RESTRICTED_PATTERNS.map((r) => r.category))
        const expected = new Set([
            "账号变更",
            "账号提权",
            "密码操作",
            "凭据导出",
            "票据操作",
            "横向移动",
            "隧道建立",
            "域控操作",
        ])
        for (const cat of expected) {
            expect(categories.has(cat)).toBe(true)
        }
    })

    test("all patterns have at least one token", () => {
        for (const rule of RESTRICTED_PATTERNS) {
            expect(rule.tokens.length).toBeGreaterThan(0)
            expect(rule.category).toBeTruthy()
        }
    })
})
