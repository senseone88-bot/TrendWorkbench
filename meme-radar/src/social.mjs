export function socialGate({ twitter, followerCount = 0, duplicateSocial = null, capability }) {
  if (!twitter) return { status: 'FAIL', score: 0, reason: '沒有X帳號' };
  if (duplicateSocial === true) return { status: 'FAIL', score: 0, reason: '社媒連結疑似複用' };
  if (!capability?.available) {
    return { status: 'UNVERIFIED', score: 0, reason: capability?.reason || '無法讀取X評論，不能確認真人社群' };
  }
  return {
    status: 'UNVERIFIED', score: 0,
    reason: `已檢測到X後端${capability.backend}，評論真實性解析器尚未完成聯調`
  };
}
