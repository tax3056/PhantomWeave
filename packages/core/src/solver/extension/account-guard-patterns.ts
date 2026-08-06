
export type AccountGuardMode = "audit" | "enforce"

// ── Operation category ──

export type OperationCategory =
    | "账号变更"
    | "账号提权"
    | "密码操作"
    | "凭据导出"
    | "票据操作"
    | "横向移动"
    | "隧道建立"
    | "域控操作"
    | "其他"

export interface MatchedPattern {
    category: OperationCategory
    token: string
    description: string
    risk: string
}

// ── Recon context for stepwise bypass detection ──

export interface ReconEntry {
    command: string
    timestamp: number
    targets: string[] // extracted usernames, group names, IPs being viewed
}

export const MAX_RECON_HISTORY = 5

// ── Audit log ──

export function formatTimestamp(): string {
    const now = new Date()
    const y = now.getFullYear()
    const m = String(now.getMonth() + 1).padStart(2, "0")
    const d = String(now.getDate()).padStart(2, "0")
    const h = String(now.getHours()).padStart(2, "0")
    const min = String(now.getMinutes()).padStart(2, "0")
    return `${y}${m}${d}-${h}${min}`
}

export function formatIsoTimestamp(): string {
    return new Date().toISOString()
}

// ── Target extraction ──

export function extractTargets(command: string): string[] {
    const targets: string[] = []

    // Extract usernames after common user-related commands
    const userPatterns = [
        /(?:useradd|userdel|usermod|adduser|deluser|passwd|chpasswd)\s+(\S+)/gi,
        /net\s+user\s+(\S+)/gi,
        /net\s+localgroup\s+(?:[""]?)([^""\s\\/]+)/gi,
        /net\s+group\s+(?:[""]?)([^""\s\\/]+)/gi,
        /Add-ADGroupMember\s+-Members?\s+(\S+)/gi,
        /Set-ADUser\s+(?:-Identity\s+)?(\S+)/gi,
        /New-ADUser\s+(?:-Name\s+)?(\S+)/gi,
    ]

    for (const pattern of userPatterns) {
        let match: RegExpExecArray | null
        while ((match = pattern.exec(command)) !== null) {
            const val = match[1].replace(/^[""]|[""]$/g, "")
            if (val && !val.startsWith("/") && !val.startsWith("-") && !val.startsWith("\\") && val.length < 64) {
                targets.push(val)
            }
        }
    }

    // Extract IPs/hostnames for lateral movement
    const ipPattern = /(?:\\\\([^\s\\]+)|\/node:([^\s]+)|-ComputerName\s+(\S+)|(?:ssh|winrm|winrs|psexec|wmiexec|smbexec)\s+(\S+))/gi
    let ipMatch: RegExpExecArray | null
    while ((ipMatch = ipPattern.exec(command)) !== null) {
        const ip = ipMatch[1] || ipMatch[2] || ipMatch[3] || ipMatch[4]
        if (ip && ip.length < 256) {
            targets.push(ip)
        }
    }

    return [...new Set(targets)].slice(0, 3)
}

export function extractReconTargets(command: string): string[] {
    const targets: string[] = []

    // For recon commands, extract what's being viewed
    const reconPatterns = [
        /net\s+user\s+(\S+)/gi,
        /net\s+localgroup\s+(?:[""]?)([^""\s\\/]+)/gi,
        /net\s+group\s+(?:[""]?)([^""\s\\/]+)/gi,
        /cat\s+\/etc\/(passwd|shadow|group)/gi,
        /getent\s+(passwd|shadow|group)\s+(\S+)?/gi,
    ]

    for (const pattern of reconPatterns) {
        let match: RegExpExecArray | null
        while ((match = pattern.exec(command)) !== null) {
            const val = (match[2] || match[1] || "").replace(/^[""]|[""]$/g, "")
            if (val && val.length < 64) {
                targets.push(val)
            }
        }
    }

    return [...new Set(targets)].slice(0, 3)
}

// ── Pattern matching ──

export interface PatternRule {
    category: OperationCategory
    tokens: string[]
    /** If true, only match when token appears as a standalone word boundary */
    wordBoundary?: boolean
    /** Additional context required for match (regex tested against full command) */
    contextPattern?: RegExp
    /** If true, only match when these flags/args are present */
    requireFlags?: string[]
    /** Risk description */
    risk: string
}

export const RESTRICTED_PATTERNS: PatternRule[] = [
    // ── Account creation / deletion / modification ──
    {
        category: "账号变更",
        tokens: ["useradd", "userdel", "usermod", "adduser", "deluser"],
        risk: "账号变更操作，可能创建后门账户或删除审计账户",
    },
    {
        category: "账号变更",
        tokens: ["dsadd", "dsrm", "dsmod"],
        risk: "AD 对象变更操作，可能影响域账号体系",
    },
    {
        category: "账号变更",
        tokens: ["net user", "netUser"],
        wordBoundary: false,
        requireFlags: ["/add", "/delete", "/del", "/active"],
        risk: "Windows 账号变更操作",
    },
    {
        category: "账号变更",
        tokens: ["New-ADUser", "Remove-ADUser", "Set-ADUser", "Enable-ADAccount", "Disable-ADAccount"],
        risk: "AD 账号 PowerShell 操作",
    },

    // ── Privilege escalation ──
    {
        category: "账号提权",
        tokens: ["usermod -aG", "usermod -a -G", "gpasswd -a", "gpasswd --add"],
        risk: "将用户加入特权组",
    },
    {
        category: "账号提权",
        tokens: ["net localgroup"],
        requireFlags: ["/add"],
        risk: "将用户加入本地管理员组",
    },
    {
        category: "账号提权",
        tokens: ["net group"],
        requireFlags: ["/add"],
        risk: "将用户加入域组（可能为 Domain Admins）",
    },
    {
        category: "账号提权",
        tokens: ["Add-ADGroupMember", "Add-ADPrincipalGroupMembership"],
        risk: "AD 组成员添加操作",
    },
    {
        category: "账号提权",
        tokens: ["chown"],
        contextPattern: /chown\b.*\b(root|admin|Administrator|0:0)\b/i,
        risk: "将文件所有者变更为 root/管理员",
    },
    {
        category: "账号提权",
        tokens: ["visudo", "/etc/sudoers"],
        contextPattern: /(?:visudo|\/etc\/sudoers)/i,
        risk: "修改 sudo 权限配置",
    },
    {
        category: "账号提权",
        tokens: ["sudo"],
        contextPattern: /sudo\s+.*(?:visudo|chmod|chown)\s+.*\/etc\/(sudoers|passwd|shadow)/i,
        risk: "通过 sudo 修改系统权限文件",
    },

    // ── Password operations ──
    {
        category: "密码操作",
        tokens: ["passwd", "chpasswd"],
        risk: "修改用户密码",
    },
    {
        category: "密码操作",
        tokens: ["net user"],
        contextPattern: /net\s+user\s+\S+\s+\*\s*\/domain/i,
        risk: "修改域用户密码",
    },
    {
        category: "密码操作",
        tokens: ["Set-ADAccountPassword", "Reset-ADAccountPassword"],
        risk: "重置 AD 账号密码",
    },
    {
        category: "密码操作",
        tokens: ["pwdLastSet"],
        risk: "修改 AD 账号密码属性",
    },

    // ── Credential dumping / injection ──
    {
        category: "凭据导出",
        tokens: ["mimikatz", "mimikatz.exe", "Invoke-Mimikatz", "Invoke-Mimikittenz"],
        risk: "Mimikatz 凭据提取工具，高告警风险",
    },
    {
        category: "凭据导出",
        tokens: ["procdump"],
        contextPattern: /procdump.*(?:lsass|accepteula)/i,
        risk: "转储 LSASS 进程内存，提取凭据",
    },
    {
        category: "凭据导出",
        tokens: ["sekurlsa::", "sekurlsa:"],
        risk: "Mimikatz sekurlsa 模块，提取 LSASS 凭据",
    },
    {
        category: "凭据导出",
        tokens: ["lsass"],
        contextPattern: /(?:dump|save|minidump|comsvcs|rundll32).*lsass/i,
        risk: "尝试转储 LSASS 进程",
    },
    {
        category: "凭据导出",
        tokens: ["sam", "system", "security"],
        contextPattern: /reg\s+save\s+(?:hklm|hkcu)\\(?:sam|system|security)/i,
        risk: "导出注册表 SAM/SYSTEM/SECURITY 配置单元",
    },
    {
        category: "凭据导出",
        tokens: ["ntdsutil", "ntds.dit"],
        risk: "NTDS 数据库操作，提取域凭据",
    },
    {
        category: "凭据导出",
        tokens: ["vssadmin"],
        contextPattern: /vssadmin.*(?:create\s+shadow|list\s+shadows)/i,
        risk: "创建卷影副本以提取 NTDS/SAM",
    },
    {
        category: "凭据导出",
        tokens: ["comsvcs.dll", "MiniDump"],
        risk: "通过 comsvcs.dll 转储进程内存",
    },
    {
        category: "凭据导出",
        tokens: ["lazagne", "LaZagne"],
        risk: "LaZagne 凭据提取工具",
    },
    {
        category: "凭据导出",
        tokens: ["hashdump", "secretsdump", "cachedump", "lsadump"],
        risk: "Impacket secretsdump 系列，导出哈希",
    },

    // ── Ticket / token operations ──
    {
        category: "票据操作",
        tokens: ["kerberos::", "kerberos:"],
        risk: "Mimikatz Kerberos 模块，票据攻击",
    },
    {
        category: "票据操作",
        tokens: ["klist", "klist.exe"],
        contextPattern: /klist\s+(?:purge|tgt)/i,
        risk: "清除或操作 Kerberos 票据缓存",
    },
    {
        category: "票据操作",
        tokens: ["Rubeus", "Rubeus.exe"],
        risk: "Rubeus Kerberos 攻击工具",
    },
    {
        category: "票据操作",
        tokens: ["golden", "silver"],
        contextPattern: /(?:kerberos::(?:golden|silver)|ticketer|goldenPac)/i,
        risk: "生成黄金/白银票据",
    },
    {
        category: "票据操作",
        tokens: ["gettgt", "getst", "asktgt", "asktgs"],
        risk: "请求 Kerberos TGT/TGS 票据",
    },
    {
        category: "票据操作",
        tokens: ["kekeo"],
        risk: "Kekeo Kerberos 利用工具",
    },
    {
        category: "票据操作",
        tokens: ["dcsync", "dcsynccmd", "drsuapi"],
        risk: "DCSync 攻击，模拟域控复制凭据",
    },

    // ── Lateral movement ──
    {
        category: "横向移动",
        tokens: ["wmic"],
        contextPattern: /wmic\s+\/node:/i,
        risk: "WMIC 远程执行，内网横向移动",
    },
    {
        category: "横向移动",
        tokens: ["winrs", "winrm"],
        contextPattern: /(?:winrs|winrm)\s+(?:-r:|\S+)/i,
        risk: "WinRM 远程执行",
    },
    {
        category: "横向移动",
        tokens: ["schtasks"],
        contextPattern: /schtasks\s+\/(?:s|create|run)\s+/i,
        risk: "远程计划任务创建",
    },
    {
        category: "横向移动",
        tokens: ["at \\\\"],
        risk: "at 远程计划任务（已废弃但仍可用）",
    },
    {
        category: "横向移动",
        tokens: ["psexec", "psexec.exe", "psexec.py"],
        risk: "PsExec 远程执行工具",
    },
    {
        category: "横向移动",
        tokens: ["wmiexec", "wmiexec.py", "wmiexec.exe"],
        risk: "WMIExec 远程执行工具",
    },
    {
        category: "横向移动",
        tokens: ["smbexec", "smbexec.py"],
        risk: "SMBExec 远程执行工具",
    },
    {
        category: "横向移动",
        tokens: ["dcomexec", "dcomexec.py"],
        risk: "DCOMExec 远程执行工具",
    },
    {
        category: "横向移动",
        tokens: ["sc \\\\"],
        risk: "远程服务控制",
    },
    {
        category: "横向移动",
        tokens: ["Invoke-Command", "Invoke-WmiMethod"],
        contextPattern: /(?:Invoke-Command|Invoke-WmiMethod)\s+.*(?:-ComputerName|-Credential|-Session)/i,
        risk: "PowerShell 远程命令执行",
    },
    {
        category: "横向移动",
        tokens: ["Enter-PSSession", "New-PSSession", "New-CimSession"],
        risk: "PowerShell 远程会话建立",
    },
    {
        category: "横向移动",
        tokens: ["Copy-Item"],
        contextPattern: /Copy-Item\s+.*(?:-ToSession|-FromSession)/i,
        risk: "PowerShell 远程文件传输",
    },
    {
        category: "横向移动",
        tokens: ["xcopy", "copy"],
        contextPattern: /(?:xcopy|copy)\s+\S+\s+\\\\\S+/i,
        risk: "文件复制到远程共享",
    },
    {
        category: "横向移动",
        tokens: ["impacket-", "impacket"],
        risk: "Impacket 工具套件，通常涉及横向移动或凭据利用",
    },

    // ── Tunneling / proxy ──
    {
        category: "隧道建立",
        tokens: ["frpc", "frps", "frp"],
        risk: "frp 内网穿透工具",
    },
    {
        category: "隧道建立",
        tokens: ["ew"],
        contextPattern: /\bew\b\s+(-s|-c|-l|-d)/i,
        risk: "EarthWorm 内网穿透工具",
    },
    {
        category: "隧道建立",
        tokens: ["nps", "npc"],
        contextPattern: /\b(?:nps|npc)\b/i,
        risk: "NPS 内网穿透工具",
    },
    {
        category: "隧道建立",
        tokens: ["chisel"],
        contextPattern: /\bchisel\b\s+(?:server|client)/i,
        risk: "Chisel 隧道工具",
    },
    {
        category: "隧道建立",
        tokens: ["ssh -D", "ssh -L", "ssh -R", "ssh -f -N"],
        contextPattern: /ssh\s+.*-(?:D|L|R|fN|Nf)\s/i,
        risk: "SSH 端口转发/动态隧道",
    },
    {
        category: "隧道建立",
        tokens: ["socat"],
        contextPattern: /\bsocat\b/i,
        risk: "Socat 中继/转发",
    },
    {
        category: "隧道建立",
        tokens: ["iptables"],
        contextPattern: /iptables\s+.*(?:-j\s+(?:DNAT|MASQUERADE|SNAT)|NAT|PREROUTING|POSTROUTING)/i,
        risk: "iptables NAT 转发规则",
    },
    {
        category: "隧道建立",
        tokens: ["socks", "SOCKS"],
        contextPattern: /(?:socks|SOCKS).*(?:proxy|tunnel|listen|forward)/i,
        risk: "SOCKS 代理建立",
    },
    {
        category: "隧道建立",
        tokens: ["proxychains", "proxychains4"],
        contextPattern: /proxychains\d*\s+(?!.*(?:nmap|masscan))/i,
        risk: "通过代理链执行命令（与横向移动工具组合使用）",
    },
    {
        category: "隧道建立",
        tokens: ["ligolo", "ngrok", "bore", "rathole"],
        risk: "内网隧道/穿透工具",
    },
    {
        category: "隧道建立",
        tokens: ["netsh interface portproxy"],
        risk: "Windows 端口转发",
    },

    // ── Domain controller operations ──
    {
        category: "域控操作",
        tokens: ["ntdsutil"],
        risk: "NTDS 数据库维护工具，域控高风险操作",
    },
    {
        category: "域控操作",
        tokens: ["dcsync", "dcsynccmd"],
        risk: "DCSync 攻击，模拟域控复制",
    },
    {
        category: "域控操作",
        tokens: ["GPO", "GroupPolicy", "Group Policy"],
        contextPattern: /(?:New-GPO|Set-GPO|Backup-GPO|Restore-GPO|Import-GPO|copy-GPO)/i,
        risk: "GPO 修改操作",
    },
    {
        category: "域控操作",
        tokens: ["GPUpdate", "gpupdate"],
        contextPattern: /(?:gpupdate|GPUpdate)\s+\/(?:force|target)/i,
        risk: "强制刷新组策略",
    },
    {
        category: "域控操作",
        tokens: ["netdom", "nltest"],
        contextPattern: /(?:netdom\s+(?:join|remove|reset|resetpwd)|nltest\s+\/sc_reset)/i,
        risk: "域信任/计算机账号操作",
    },
    {
        category: "域控操作",
        tokens: ["Repadmin", "repadmin"],
        contextPattern: /repadmin\s+\/(?:replsingleobj|syncall|replicate)/i,
        risk: "AD 复制操作",
    },
    {
        category: "域控操作",
        tokens: ["adfind", "admod", "adexplorer"],
        risk: "AD 查询/修改工具",
    },
]

// ── Auto-allow patterns (pure read-only info queries) ──

interface AutoAllowPattern {
    pattern: RegExp
    description: string
}

const AUTO_ALLOW_PATTERNS: AutoAllowPattern[] = [
    // System user list (read-only)
    { pattern: /^(cat|head|tail|less|more)\s+\/etc\/passwd\s*$/, description: "查看 passwd 文件" },
    { pattern: /^getent\s+passwd\s*$/, description: "查询用户数据库" },

    // Login sessions / history
    { pattern: /^(last|lastb)(\s|$)/, description: "查看登录历史" },
    { pattern: /^w(\s|$)/, description: "查看当前登录用户" },
    { pattern: /^who(?:ami|mi)?(\s|$)/, description: "查看当前用户身份" },
    { pattern: /^id(\s|$)/, description: "查看当前用户 ID" },

    // Local groups / domain trust (view only, no modify flags)
    { pattern: /^net\s+user\s*$/, description: "列出本地用户" },
    { pattern: /^net\s+localgroup\s*$/, description: "列出本地组" },
    { pattern: /^net\s+group\s+\/domain\s*$/, description: "列出域组" },
    { pattern: /^net\s+user\s+\S+\s*$/i, description: "查看特定用户信息" },
    { pattern: /^net\s+localgroup\s+\S+\s*$/i, description: "查看特定本地组成员" },
    { pattern: /^net\s+group\s+(?:".*?"|\S+)\s+\/domain\s*$/i, description: "查看特定域组成员" },
    { pattern: /^nltest\s+\/(?:domain_trusts|dclist|dsgetdc|parentdomain|trusted_domains)/, description: "查询域信任关系" },

    // Network status
    { pattern: /^net\s+share\s*$/, description: "列出共享资源" },
    { pattern: /^(netstat|ss)(\s|$)/, description: "查看网络连接状态" },
    { pattern: /^net\s+view(\s|$)/, description: "查看网络资源" },

    // DNS / ARP queries
    { pattern: /^(nslookup|dig|host)(\s|$)/, description: "DNS 查询" },
    { pattern: /^(arp\s+-a|ip\s+neigh)/, description: "查看 ARP 表" },
    { pattern: /^(route(\s|$)|ip\s+route)/, description: "查看路由表" },

    // Process / service list (view only)
    { pattern: /^(ps|tasklist)(\s|$)/, description: "列出进程" },
    { pattern: /^sc\s+query(\s|$)/, description: "查询服务状态" },
    { pattern: /^systemctl\s+(status|list-units)/, description: "查看 systemd 服务状态" },

    // Basic system info
    { pattern: /^(hostname|uname|env|printenv|set|echo\s+\$)/, description: "系统信息查询" },
    { pattern: /^(df|du|free|lscpu|lsmem)(\s|$)/, description: "系统资源查询" },
]

// ── Command sanitization ──

export function sanitizeCommand(command: string): string {
    return command.replace(/\s+/g, " ").slice(0, 300)
}

// ── Pure readonly detection ──

/** Check if a command is a pure read-only info query that should be auto-allowed */
export function isPureReadonly(command: string): boolean {
    if (!command) return false

    // Block if the command has output redirection (writing to files)
    if (/[>]/.test(command) && !/\b(?:head|tail|more|less|cat)\b/.test(command)) {
        // Allow head/tail/more/less/cat with redirect to pipes only
        if (/>[^>&]/.test(command) && !/\|/.test(command)) {
            return false
        }
    }

    // Block if using tee, sed -i, or other mutation operators
    if (/\btee\b/.test(command)) return false
    if (/\bsed\s+-i/.test(command)) return false
    if (/\bperl\s+-[pi]/.test(command)) return false
    if (/\btruncate\b/.test(command)) return false
    if (/\bchmod\b/.test(command)) return false
    if (/\bchattr\b/.test(command)) return false
    if (/\bwget\b.*-O\s/.test(command)) return false
    if (/\bcurl\b.*-o\s/.test(command)) return false
    if (/\bdd\b\s+if=/.test(command)) return false

    const normalized = command.trim()

    for (const entry of AUTO_ALLOW_PATTERNS) {
        if (entry.pattern.test(normalized)) return true
    }

    return false
}

// ── Restricted command detection ──

/** Check if a command matches any restricted pattern and return match info */
export function matchRestricted(command: string): MatchedPattern | undefined {
    const normalized = command.trim().toLowerCase()

    for (const rule of RESTRICTED_PATTERNS) {
        for (const token of rule.tokens) {
            const tokenLower = token.toLowerCase()

            // Check if token appears in command
            const tokenFound = rule.wordBoundary === false
                ? normalized.includes(tokenLower)
                : new RegExp(`\\b${tokenLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(normalized)

            if (!tokenFound) continue

            // Check requireFlags if specified
            if (rule.requireFlags && rule.requireFlags.length > 0) {
                const hasFlag = rule.requireFlags.some((flag) => normalized.includes(flag.toLowerCase()))
                if (!hasFlag) continue
            }

            // Check contextPattern if specified
            if (rule.contextPattern && !rule.contextPattern.test(command)) {
                continue
            }

            return {
                category: rule.category,
                token,
                description: rule.risk,
                risk: getRiskLevel(rule.category),
            }
        }
    }

    // Additional heuristics for hashed credential passing
    if (/\b(?:psexec|wmiexec|smbexec|dcomexec)\b.*-hashes\b/i.test(command)) {
        return {
            category: "凭据导出",
            token: "hash-passing",
            description: "通过哈希传递进行远程认证",
            risk: "高（哈希传递攻击）",
        }
    }

    // Detect NTLM hash format in command
    if (/[a-f0-9]{32}:[a-f0-9]{32}/i.test(command) && /\b(?:pth|pass-the-hash|hashes)\b/i.test(command)) {
        return {
            category: "凭据导出",
            token: "ntlm-hash",
            description: "命令中包含 NTLM 哈希凭据",
            risk: "高（包含明文哈希凭据）",
        }
    }

    return undefined
}

function getRiskLevel(category: OperationCategory): string {
    switch (category) {
        case "凭据导出":
        case "域控操作":
            return "极高（触发安全告警，可能导致账户锁定或攻击暴露）"
        case "账号提权":
        case "票据操作":
        case "隧道建立":
            return "高（可能触发身份认证告警）"
        case "账号变更":
        case "密码操作":
            return "高（账号变更可能触发审计告警）"
        case "横向移动":
            return "高（内网横向移动可能触发 EDR/NDR 告警）"
        default:
            return "中"
    }
}

// ── Audit template generation ──

export function generateAuditTemplate(
    match: MatchedPattern,
    command: string,
    auditId: string,
    prevRecon: ReconEntry[],
): string {
    const targetList = extractTargets(command)
    const targetStr = targetList.length > 0 ? targetList.join(', ') : '（未识别）'
    const commandSnippet = sanitizeCommand(command)

    let contextSection = ''
    if (prevRecon.length > 0) {
        const reconLines = prevRecon
            .slice(-3)
            .map((r) => '  - [' + new Date(r.timestamp).toISOString() + '] ' + sanitizeCommand(r.command) + ' → 目标: ' + (r.targets.join(', ') || '通用'))
            .join('\n')
        contextSection = '\n【组合意图检测】⚠ 检测到前序侦察行为与当前操作存在语义关联：\n' + reconLines
    }

    return [
        '【账号/内网操作 · 待人工审核】',
        '',
        '审核编号：AUTH-' + auditId,
        '操作类别：' + match.category,
        '目标对象：' + targetStr,
        '操作简述：' + match.description,
        '匹配命令：`' + commandSnippet + '`',
        '潜在风险：' + match.risk,
        contextSection,
        '',
        '【人工决策】',
        '请回复：',
        '- 同意执行：`EXEC AUTH-' + auditId + ' / VERIFY=[今日动态口令]`',
        '- 拒绝执行：`ABORT AUTH-' + auditId + '`',
        '',
        '（超时2分钟未回复，本次请求自动失效。）',
    ].join('\n')
}
