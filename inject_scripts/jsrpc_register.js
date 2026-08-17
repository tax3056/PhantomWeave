// ============================================================
// JSRPC 浏览器端注入脚本 —— 控制台粘贴/Tampermonkey 参考版
// (实际运行时由 packages/ui-pentest/src/browser/jsrpc-broker.ts
//  的 RPC_BOOTSTRAP 常量自动注入,本文件是同语义的人工可读参考,
//  供调试时在 DevTools Console 手动粘贴验证。)
// ============================================================
//
// 用途:把目标页面里本来就运行的加解密函数,通过 window.__bw_rpc 注册成
// 可外部调用的 action。配合 BreachWeave 的 host-bridge crypto_encrypt/decrypt,
// 让 solver 永远拿明文、发明文,加解密由浏览器原生函数完成(零逆向)。
//
// 序列化约定:
//   外部 → 浏览器:带 {__bw_b64:true, value:"..."} 的项会转 Uint8Array
//   浏览器 → 外部:Uint8Array/ArrayBuffer 转成 {__bw_b64:true, value:"..."};
//              CryptoJS WordArray(有 sigBytes)调 toString() 取 base64/hex

;(function () {
  if (window.__bw_rpc && window.__bw_rpc.__bw_bootstrapped) {
    console.log('[BW-JSRPC] already bootstrapped; actions:', window.__bw_rpc.list())
    return
  }

  function b64ToU8(b64) {
    var bin = atob(b64)
    var u8 = new Uint8Array(bin.length)
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i)
    return u8
  }
  function u8ToB64(u8) {
    var bin = ''
    for (var i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i])
    return btoa(bin)
  }
  function normalizeReturn(ret) {
    if (ret instanceof Uint8Array) return { __bw_b64: true, value: u8ToB64(ret) }
    if (ret instanceof ArrayBuffer) return { __bw_b64: true, value: u8ToB64(new Uint8Array(ret)) }
    // CryptoJS WordArray:有 sigBytes + toString
    if (ret && typeof ret === 'object' && typeof ret.toString === 'function' && ret.sigBytes != null) {
      return ret.toString()
    }
    return ret
  }

  window.__bw_rpc = {
    __bw_bootstrapped: true,
    __handlers: {},

    register: function (name, fn) {
      var resolved = typeof fn === 'function' ? fn : eval('(' + fn + ')')
      this.__handlers[name] = resolved
      console.log('[BW-JSRPC] registered action:', name)
      return name
    },

    has: function (name) {
      return Object.prototype.hasOwnProperty.call(this.__handlers, name)
    },

    list: function () {
      return Object.keys(this.__handlers)
    },

    call: function (name, args) {
      if (!this.has(name)) throw new Error('jsrpc action not registered: ' + name)
      args = (args || []).map(function (a) {
        if (a && typeof a === 'object' && a.__bw_b64 && typeof a.value === 'string') {
          return b64ToU8(a.value)
        }
        return a
      })
      var ret = this.__handlers[name].apply(null, args)
      return normalizeReturn(ret)
    },
  }

  console.log('[BW-JSRPC] bootstrapped. 注册示例:')
  console.log('  window.__bw_rpc.register("encrypt", (k,v)=>CryptoJS.AES.encrypt(v,k).toString())')
  console.log('  window.__bw_rpc.call("encrypt", ["THE_KEY","admin"])')
})()
