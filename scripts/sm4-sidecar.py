#!/usr/bin/env python3
# sm4-sidecar.py — 国密 SM4 ECB/CBC sidecar (纯 Python,零第三方依赖)
#
# 为什么自实现:pycryptodome 无 SM4,gmssl 不在容器镜像也不一定在宿主。本 sidecar 用
# 纯标准库实现 GM/T 0002-2012 SM4,宿主侧 host-crypto-engine.ts 的 sm4ViaPython
# 经子进程调用它(AICryptoProxy 融合,国密仅 SM4 的用户决策)。
#
# 协议(一次性 spawn,非常驻):读一行 JSON → 输出结果字符串 → 退出。
#   stdin:  {"op":"encrypt|decrypt", "mode":"ecb|cbc", "keyHex":"<32 hex>",
#            "ivHex":"<32 hex, cbc 才用>", "data":"<字符串>", "enc":"base64|hex|raw|urlsafe-base64"}
#   stdout (成功): 仅结果字符串 + 换行(encrypt→密文编码串;decrypt→明文 utf8)
#   stderr (失败): traceback; exit 1
#
# enc 语义:
#   encrypt: data 是明文 utf8;输出密文按 enc 编码(base64 默认)。
#   decrypt: data 是按 enc 编码的密文串;先解码为字节→解密→utf8 明文。
# PKCS7 填充(对齐 CryptoJS/node:crypto 默认),与 host-crypto-engine AES 分支一致。

import sys
import json
import base64
import binascii

# ── SM4 常量 (GM/T 0002-2012) ──

SBOX = [
    0xd6,0x90,0xe9,0xfe,0xcc,0xe1,0x3d,0xb7,0x16,0xb6,0x14,0xc2,0x28,0xfb,0x2c,0x05,
    0x2b,0x67,0x9a,0x76,0x2a,0xbe,0x04,0xc3,0xaa,0x44,0x13,0x26,0x49,0x86,0x06,0x99,
    0x9c,0x42,0x50,0xf4,0x91,0xef,0x98,0x7a,0x33,0x54,0x0b,0x43,0xed,0xcf,0xac,0x62,
    0xe4,0xb3,0x1c,0xa9,0xc9,0x08,0xe8,0x95,0x80,0xdf,0x94,0xfa,0x75,0x8f,0x3f,0xa6,
    0x47,0x07,0xa7,0xfc,0xf3,0x73,0x17,0xba,0x83,0x59,0x3c,0x19,0xe6,0x85,0x4f,0xa8,
    0x68,0x6b,0x81,0xb2,0x71,0x64,0xda,0x8b,0xf8,0xeb,0x0f,0x4b,0x70,0x56,0x9d,0x35,
    0x1e,0x24,0x0e,0x5e,0x63,0x58,0xd1,0xa2,0x25,0x22,0x7c,0x3b,0x01,0x21,0x78,0x87,
    0xd4,0x00,0x46,0x57,0x9f,0xd3,0x27,0x52,0x4c,0x36,0x02,0xe7,0xa0,0xc4,0xc8,0x9e,
    0xea,0xbf,0x8a,0xd2,0x40,0xc7,0x38,0xb5,0xa3,0xf7,0xf2,0xce,0xf9,0x61,0x15,0xa1,
    0xe0,0xae,0x5d,0xa4,0x9b,0x34,0x1a,0x55,0xad,0x93,0x32,0x30,0xf5,0x8c,0xb1,0xe3,
    0x1d,0xf6,0xe2,0x2e,0x82,0x66,0xca,0x60,0xc0,0x29,0x23,0xab,0x0d,0x53,0x4e,0x6f,
    0xd5,0xdb,0x37,0x45,0xde,0xfd,0x8e,0x2f,0x03,0xff,0x6a,0x72,0x6d,0x6c,0x5b,0x51,
    0x8d,0x1b,0xaf,0x92,0xbb,0xdd,0xbc,0x7f,0x11,0xd9,0x5c,0x41,0x1f,0x10,0x5a,0xd8,
    0x0a,0xc1,0x31,0x88,0xa5,0xcd,0x7b,0xbd,0x2d,0x74,0xd0,0x12,0xb8,0xe5,0xb4,0xb0,
    0x89,0x69,0x97,0x4a,0x0c,0x96,0x77,0x7e,0x65,0xb9,0xf1,0x09,0xc5,0x6e,0xc6,0x84,
    0x18,0xf0,0x7d,0xec,0x3a,0xdc,0x4d,0x20,0x79,0xee,0x5f,0x3e,0xd7,0xcb,0x39,0x48,
]

FK = [0xa3b1bac6, 0x56aa3350, 0x677d9197, 0xb27022dc]

# CK[i] = (ck_{i,0}<<24)|(ck_{i,1}<<16)|(ck_{i,2}<<8)|ck_{i,3}, ck_{i,j}=((4i+j)*7)&0xff
CK = []
for _i in range(32):
    _v = 0
    for _j in range(4):
        _v |= (((4 * _i + _j) * 7) & 0xff) << (24 - 8 * _j)
    CK.append(_v)

MASK32 = 0xffffffff


def _rotl(x, n):
    n &= 31
    return ((x << n) | (x >> (32 - n))) & MASK32


def _tau(a):
    """非线性变换 τ:对 32 位字的 4 字节逐个过 SBOX。"""
    return (SBOX[(a >> 24) & 0xff] << 24) | \
           (SBOX[(a >> 16) & 0xff] << 16) | \
           (SBOX[(a >> 8) & 0xff] << 8) | \
           (SBOX[a & 0xff])


def _t(x):
    """合成变换 T = L ∘ τ (加密用)。"""
    b = _tau(x)
    return b ^ _rotl(b, 2) ^ _rotl(b, 10) ^ _rotl(b, 18) ^ _rotl(b, 24)


def _tprime(x):
    """合成变换 T' = L' ∘ τ (密钥扩展用)。"""
    b = _tau(x)
    return b ^ _rotl(b, 13) ^ _rotl(b, 23)


def _key_schedule(mk):
    """mk: 16 bytes → rk[32] (32 个 32 位轮密钥)。
    rk_i = K_{i+4} = K_i XOR T'(K_{i+1} XOR K_{i+2} XOR K_{i+3} XOR CK_i)
    注意 T' 作用于「三个轮字 XOR CK_i」的整体,不是单独 CK_i。"""
    k = [int.from_bytes(mk[i * 4:i * 4 + 4], "big") ^ FK[i] for i in range(4)]
    rk = []
    for i in range(32):
        tmp = k[i + 1] ^ k[i + 2] ^ k[i + 3] ^ CK[i]
        nk = k[i] ^ _tprime(tmp)
        k.append(nk)
        rk.append(nk)
    return rk


def _crypt_block(block, rk):
    """单块 16 字节加/解密 (32 轮)。rk 原序=加密,反序=解密。
    X_{i+4} = X_i XOR T(X_{i+1} XOR X_{i+2} XOR X_{i+3} XOR rk_i)
    T 作用于「三个轮字 XOR rk_i」整体。"""
    x = [int.from_bytes(block[i * 4:i * 4 + 4], "big") for i in range(4)]
    for i in range(32):
        tmp = x[i + 1] ^ x[i + 2] ^ x[i + 3] ^ rk[i]
        nx = x[i] ^ _t(tmp)
        x.append(nx)
    # 输出逆序:(X35,X34,X33,X32)
    out = b"".join(x[35 - i].to_bytes(4, "big") for i in range(4))
    return out


# ── PKCS7 填充 ──

def _pkcs7_pad(data: bytes) -> bytes:
    pad = 16 - (len(data) % 16)
    return data + bytes([pad]) * pad


def _pkcs7_unpad(data: bytes) -> bytes:
    if not data or len(data) % 16 != 0:
        raise ValueError("SM4 解密:密文长度非 16 倍数")
    pad = data[-1]
    if pad < 1 or pad > 16 or data[-pad:] != bytes([pad]) * pad:
        raise ValueError("SM4 解密:PKCS7 填充非法")
    return data[:-pad]


# ── 编码 ──

def _decode_cipher(data: str, enc: str) -> bytes:
    enc = (enc or "base64").lower()
    if enc in ("base64",):
        return base64.b64decode(data)
    if enc in ("urlsafe-base64", "urlsafe_b64"):
        s = data.replace("-", "+").replace("_", "/")
        pad = (-len(s)) % 4
        return base64.b64decode(s + "=" * pad)
    if enc == "hex":
        return binascii.unhexlify(data)
    if enc == "raw":
        return data.encode("utf-8")
    raise ValueError(f"未知 enc: {enc}")


def _encode_cipher(data: bytes, enc: str) -> str:
    enc = (enc or "base64").lower()
    if enc in ("base64",):
        return base64.b64encode(data).decode("ascii")
    if enc in ("urlsafe-base64", "urlsafe_b64"):
        return base64.urlsafe_b64encode(data).decode("ascii")
    if enc == "hex":
        return binascii.hexlify(data).decode("ascii")
    if enc == "raw":
        return data.decode("utf-8")
    raise ValueError(f"未知 enc: {enc}")


# ── ECB / CBC ──

def _sm4_ecb(data: bytes, rk, encrypt: bool) -> bytes:
    if encrypt:
        data = _pkcs7_pad(data)
    out = bytearray()
    for i in range(0, len(data), 16):
        out += _crypt_block(data[i:i + 16], rk if encrypt else rk[::-1])
    if encrypt:
        return bytes(out)
    return _pkcs7_unpad(bytes(out))


def _sm4_cbc(data: bytes, rk, iv: bytes, encrypt: bool) -> bytes:
    if len(iv) != 16:
        raise ValueError("SM4-CBC 需 16 字节 IV")
    if encrypt:
        data = _pkcs7_pad(data)
        prev = iv
        out = bytearray()
        for i in range(0, len(data), 16):
            block = bytes(a ^ b for a, b in zip(data[i:i + 16], prev))
            c = _crypt_block(block, rk)
            out += c
            prev = c
        return bytes(out)
    # decrypt
    prev = iv
    out = bytearray()
    for i in range(0, len(data), 16):
        c = data[i:i + 16]
        p = _crypt_block(c, rk[::-1])
        out += bytes(a ^ b for a, b in zip(p, prev))
        prev = c
    return _pkcs7_unpad(bytes(out))


def main():
    try:
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    line = sys.stdin.readline()
    if not line.strip():
        sys.stderr.write("sm4-sidecar: 空输入\n")
        sys.exit(1)
    try:
        req = json.loads(line)
        op = req["op"]
        mode = req.get("mode", "ecb").lower()
        key_hex = req["keyHex"]
        iv_hex = req.get("ivHex", "")
        data = req["data"]
        enc = req.get("enc", "base64")
    except Exception as e:
        sys.stderr.write(f"sm4-sidecar: 参数解析失败: {e}\n")
        sys.exit(1)

    try:
        key = binascii.unhexlify(key_hex)
        if len(key) != 16:
            raise ValueError("SM4 key 必须 16 字节(128 位)")
        rk = _key_schedule(key)

        if op == "encrypt":
            plain = data.encode("utf-8")
            if mode == "cbc":
                iv = binascii.unhexlify(iv_hex) if iv_hex else b"\x00" * 16
                cipher = _sm4_cbc(plain, rk, iv, True)
            else:
                cipher = _sm4_ecb(plain, rk, True)
            sys.stdout.write(_encode_cipher(cipher, enc) + "\n")
        elif op == "decrypt":
            cipher = _decode_cipher(data, enc)
            if mode == "cbc":
                iv = binascii.unhexlify(iv_hex) if iv_hex else b"\x00" * 16
                plain = _sm4_cbc(cipher, rk, iv, False)
            else:
                plain = _sm4_ecb(cipher, rk, False)
            sys.stdout.write(plain.decode("utf-8") + "\n")
        else:
            raise ValueError(f"未知 op: {op}")
        sys.stdout.flush()
    except Exception:
        import traceback
        sys.stderr.write(traceback.format_exc() + "\n")
        sys.stderr.flush()
        sys.exit(1)


if __name__ == "__main__":
    main()
