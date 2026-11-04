import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { useEffect, useMemo, useState } from 'react'
import { View, Text, Button, Input, Image } from '@tarojs/components'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import CarePanel from '@cboard-communication-core/CarePanel'




import { identity, runtime } from '../../../../platform/taroCareRuntime'
import { createCarePageOperationContext } from '../../../../platform/carePageOperationContext'

function CareImage({ src }: { src: string }) {
  const [file, setFile] = useState('')
  useEffect(() => {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(src)
    if (!match) { setFile(''); return }
    const extension = match[1] === 'image/jpeg' ? 'jpg' : match[1].split('/')[1]
    const path = `${Taro.env.USER_DATA_PATH}/care-render-${bytesToHex(sha256((identity()?.id || '') + src))}.${extension}`
    try {
      Taro.getFileSystemManager().writeFileSync(path, Taro.base64ToArrayBuffer(match[2]))
      setFile(path)
    } catch (_) { setFile('') }
    return () => { try { Taro.getFileSystemManager().unlinkSync(path) } catch (_) {} }
  }, [src])
  return file ? <Image src={file} mode='aspectFit' style={{ width: '150px', height: '150px' }} /> : <Text>图片尚未缓存</Text>
}
// A DOM live-region role is not a WeChat native role. Keep the visible notice
// named/readable through the existing native text binding; do not claim live
// announcement or initiate application speech on the user's behalf.
function CareText({ role, 'aria-live': _live, 'aria-atomic': _atomic, children, ...props }: any) {
  const notice = role === 'status' && typeof children === 'string' ? children : ''
  return <Text {...props} ariaRole={notice ? 'text' : undefined} ariaLabel={notice || undefined}>{children}</Text>
}
const ui = { Box: View, Text: CareText, Button,
  Input: ({ onValue, type, ...props }: any) => <Input {...props} type={type === 'password' ? 'text' : type} password={type === 'password'} onInput={e => onValue(e.detail.value)} />,
  Image: CareImage }
export default function CarePage() {
  const page = useMemo(createCarePageOperationContext, [])
  const pageRuntime = useMemo(() => ({ ...runtime, captureOperationContext: page.capture }), [page])
  useDidShow(page.show)
  useDidHide(page.hide)
  useEffect(() => () => page.dispose(), [page])
  return <View style={{ padding: '16px' }}><CarePanel runtime={pageRuntime} ui={ui} /></View>
}
