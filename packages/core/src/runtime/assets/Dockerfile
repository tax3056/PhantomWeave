FROM kalilinux/kali-rolling:latest AS base

ARG KALI_MIRROR=http://mirrors.ustc.edu.cn/kali
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG ALL_PROXY
ARG NO_PROXY
ARG http_proxy
ARG https_proxy
ARG all_proxy
ARG no_proxy

ENV DEBIAN_FRONTEND=noninteractive
ENV AGENT_BROWSER_HEADLESS=1
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium

# COPY ./binary/tch-headless/tch-headless-linux-amd64 .

# RUN mv tch-headless-linux-amd64 /usr/local/bin/tch-headless

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    printf 'deb %s kali-rolling main contrib non-free non-free-firmware\n' "$KALI_MIRROR" > /etc/apt/sources.list; \
    printf 'deb-src %s kali-rolling main contrib non-free non-free-firmware\n' "$KALI_MIRROR" >> /etc/apt/sources.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        wget \
        git \
        7zip \
        7zip-rar \
        unzip \
        jq \
        file \
        xxd \
        binutils \
        openssh-client \
        openssh-server \
        iproute2 \
        iputils-ping \
        xdg-utils \
        \
        default-jre-headless \
        default-mysql-client \
        python3 \
        python-is-python3 \
        python3-pip \
        python3-venv \
        sqlite3 \
        pipx \
        \
        chromium \
        chromium-sandbox \
        fonts-liberation \
        fonts-noto-color-emoji \
        fonts-noto-cjk \
        \
        fcrackzip \
        hashcat \
        hydra \
        john \
        nmap \
        gobuster \
        whatweb \
        rarcrack \
        sslscan \
        sqlmap \
        proxychains4 \
        seclists \
        wfuzz \
        dirsearch \
        redis-tools \
        responder \
        enum4linux; \
    rm -rf /var/lib/apt/lists/*

# ── pip & git mirror config (before any pip/git operations) ──
RUN pip config set global.index-url https://pypi.tuna.tsinghua.edu.cn/simple \
    && pip config set global.trusted-host pypi.tuna.tsinghua.edu.cn \
    && git config --global url."https://github.com/".insteadOf git://github.com/ \
    && git config --global http.lowSpeedLimit 0 \
    && git config --global http.lowSpeedTime 999999 \
    && if [ -n "$HTTPS_PROXY" ]; then \
         git config --global http.proxy "$HTTPS_PROXY"; \
       elif [ -n "$https_proxy" ]; then \
         git config --global http.proxy "$https_proxy"; \
       elif [ -n "$HTTP_PROXY" ]; then \
         git config --global http.proxy "$HTTP_PROXY"; \
       fi

RUN python -m pip install --break-system-packages --ignore-installed --no-cache-dir \
        "cryptography>=36.0.1" \
        httpx \
        "idna>=3.3" \
        "pyOpenSSL>=22.0.0" \
        "requests>=2.27.0" \
        websocket-client \
        dnspython \
        pwntools \
        pycryptodome \
        pypsrp \
        scapy \
        beautifulsoup4 \
        "lxml>=4.9.2" \
        pyyaml \
        jsbeautifier \
        python-socketio \
        colorama \
        tqdm \
        rich \
        flask \
        jinja2 \
        flask-unsign \
        pyjwt \
        sympy \
        z3-solver \
        impacket \
        certipy-ad \
        bloodhound \
        ldapdomaindump \
        requests_ntlm2 \
        tldextract \
        urllib3 \
        coercer \
        dsinternals

ENV PATH="/root/.local/bin:$PATH"

RUN pipx install pypykatz || true \
    && pipx install coercer || true \
    && pipx install adidnsdump || true \
    && pipx install bloodyAD || true \
    && pipx install "git+https://github.com/Pennyw0rth/NetExec" 2>/dev/null \
    || pip install --break-system-packages netexec 2>/dev/null \
    || echo "NetExec skipped (network unavailable)"

RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - 2>/dev/null \
    && apt-get install -y --no-install-recommends nodejs 2>/dev/null \
    && rm -rf /var/lib/apt/lists/* \
    || echo "nodejs install skipped (network unavailable)"


RUN apt-get update \
    && (apt-get install -y --no-install-recommends ncat || apt-get install -y --no-install-recommends netcat-openbsd || echo "No netcat variant available") \
    && rm -rf /var/lib/apt/lists/*

FROM base AS agent-browser-builder

ARG AGENT_BROWSER_VERSION=latest

RUN npm install -g --prefix /opt/agent-browser "agent-browser@${AGENT_BROWSER_VERSION}" \
    && /opt/agent-browser/bin/agent-browser --version 2>/dev/null || true

RUN wget -q "https://github.com/ffuf/ffuf/releases/download/v2.1.0/ffuf_2.1.0_linux_amd64.tar.gz" 2>/dev/null \
    && tar -zxf ffuf_2.1.0_linux_amd64.tar.gz \
    && cp ffuf /opt/ffuf \
    || (echo "ffuf skipped" && touch /opt/ffuf)

RUN wget -q "https://github.com/ropnop/kerbrute/releases/download/v1.0.3/kerbrute_linux_amd64" 2>/dev/null \
    && cp kerbrute_linux_amd64 /opt/kerbrute \
    || (echo "kerbrute skipped" && touch /opt/kerbrute)

RUN wget -q "https://github.com/shadow1ng/fscan/releases/download/1.8.4/fscan" 2>/dev/null \
    && cp fscan /opt/fscan \
    || (echo "fscan skipped" && touch /opt/fscan)

RUN wget -q "https://github.com/projectdiscovery/nuclei/releases/download/v3.7.1/nuclei_3.7.1_linux_amd64.zip" 2>/dev/null \
    && unzip -q nuclei_3.7.1_linux_amd64.zip -d /tmp/nuclei \
    && cp /tmp/nuclei/nuclei /opt/nuclei \
    && rm -rf nuclei_3.7.1_linux_amd64.zip /tmp/nuclei \
    || (echo "nuclei skipped" && touch /opt/nuclei)

# subfinder — 真实被动子域名枚举(证书透明日志+多源聚合)。网络失败可跳过。
RUN wget -q "https://github.com/projectdiscovery/subfinder/releases/download/v2.6.7/subfinder_2.6.7_linux_amd64.zip" 2>/dev/null \
    && unzip -q -o subfinder_2.6.7_linux_amd64.zip -d /tmp/subfinder \
    && cp /tmp/subfinder/subfinder /opt/subfinder \
    && rm -rf subfinder_2.6.7_linux_amd64.zip /tmp/subfinder \
    || (echo "subfinder skipped" && touch /opt/subfinder)

# katana — Web 爬虫/crawl。非失败可跳过。
RUN wget -q "https://github.com/projectdiscovery/katana/releases/download/v1.1.2/katana_1.1.2_linux_amd64.zip" 2>/dev/null \
    && unzip -q -o katana_1.1.2_linux_amd64.zip -d /tmp/katana \
    && cp /tmp/katana/katana /opt/katana \
    && chmod +x /opt/katana \
    && rm -rf katana_1.1.2_linux_amd64.zip /tmp/katana \
    || (echo "katana skipped" && touch /opt/katana)

# dalfox — XSS 扫描/验证。
RUN wget -q "https://github.com/hahwul/dalfox/releases/download/v2.9.3/dalfox_2.9.3_linux_amd64.tar.gz" 2>/dev/null \
    && tar -zxf dalfox_2.9.3_linux_amd64.tar.gz \
    && mv dalfox /opt/dalfox \
    && chmod +x /opt/dalfox \
    && rm -rf dalfox_2.9.3_linux_amd64.tar.gz \
    || (echo "dalfox skipped" && touch /opt/dalfox)

FROM base

COPY --from=agent-browser-builder /opt/agent-browser /opt/agent-browser
COPY --from=agent-browser-builder /opt/ffuf /opt/ffuf
COPY --from=agent-browser-builder /opt/kerbrute /opt/kerbrute
COPY --from=agent-browser-builder /opt/fscan /opt/fscan
COPY --from=agent-browser-builder /opt/nuclei /opt/nuclei
COPY --from=agent-browser-builder /opt/subfinder /opt/subfinder
COPY --from=agent-browser-builder /opt/katana /opt/katana
COPY --from=agent-browser-builder /opt/dalfox /opt/dalfox

RUN ln -sf /opt/agent-browser/bin/agent-browser /usr/local/bin/agent-browser 2>/dev/null || true
RUN [ -f /opt/ffuf ] && chmod +x /opt/ffuf && ln -sf /opt/ffuf /usr/local/bin/ffuf || true
RUN [ -f /opt/kerbrute ] && chmod +x /opt/kerbrute && ln -sf /opt/kerbrute /usr/local/bin/kerbrute || true
RUN [ -f /opt/fscan ] && chmod +x /opt/fscan && ln -sf /opt/fscan /usr/local/bin/fscan || true
RUN [ -f /opt/nuclei ] && chmod +x /opt/nuclei && ln -sf /opt/nuclei /usr/local/bin/nuclei || true
RUN [ -f /opt/subfinder ] && chmod +x /opt/subfinder && ln -sf /opt/subfinder /usr/local/bin/subfinder || true
RUN [ -f /opt/katana ] && chmod +x /opt/katana && ln -sf /opt/katana /usr/local/bin/katana || true
RUN [ -f /opt/dalfox ] && chmod +x /opt/dalfox && ln -sf /opt/dalfox /usr/local/bin/dalfox || true

# nuclei-templates (|| true = skip on network failure, non-essential)
RUN git clone --depth 1 https://github.com/projectdiscovery/nuclei-templates.git /root/nuclei-templates || true

# AD 攻击工具 — each is optional, skip if GitHub unreachable
RUN git clone --depth 1 https://github.com/Ridter/noPac.git /opt/noPac || true
RUN git clone --depth 1 https://github.com/dirkjanm/CVE-2020-1472.git /opt/zerologon || true
RUN git clone --depth 1 https://github.com/ly4k/PetitPotam.git /opt/petitpotam || true
RUN git clone --depth 1 https://github.com/topotam/PetitPotam.git /opt/PetitPotam || true
RUN git clone --depth 1 https://github.com/dirkjanm/krbrelayx.git /opt/krbrelayx || true
RUN git clone --depth 1 https://github.com/dirkjanm/PKINITtools.git /opt/PKINITtools || true
RUN git clone --depth 1 https://github.com/GhostPack/Rubeus.git /opt/Rubeus || true

# rockyou（若未安装 wordlists，此命令会被忽略）
RUN gunzip -f /usr/share/wordlists/rockyou.txt.gz 2>/dev/null || true

# 如无需自定义安装，建议删除以下两段（可能重新拉入大量工具）
# COPY build/setup/ /tmp/setup/
# RUN chmod +x /tmp/setup/*.sh
# RUN for script in /tmp/setup/*.sh; do \
#         echo "Executing: $script"; \
#         bash "$script" || exit 1; \
#     done

RUN rm -rf /tmp/setup /tmp/*.zip /tmp/*.deb /var/lib/apt/lists/*

RUN touch /root/THIS_IS_DOCKER_CONTAINER_NOT_TARGET_MACHINE.txt

RUN git clone https://github.com/ticarpi/jwt_tool /opt/jwt_tool 2>/dev/null \
    && cd /opt/jwt_tool \
    && pip install --break-system-packages -r requirements.txt 2>/dev/null \
    && python3 jwt_tool.py -h 2>/dev/null \
    || echo "jwt_tool skipped (network unavailable)"
