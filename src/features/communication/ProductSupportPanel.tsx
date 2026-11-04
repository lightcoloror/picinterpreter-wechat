import { useState } from 'react'
import { Button, Text, View } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { productSupportTarget } from '../../platform/productSupport'

export default function ProductSupportPanel() {
  const [notice, setNotice] = useState('')
  const target = productSupportTarget()
  const copy = async () => {
    if (!target) return
    try {
      await Taro.setClipboardData({ data: target.value })
      setNotice(target.kind === 'email' ? '邮箱已复制，请在邮件应用中发送反馈。' : '链接已复制，请在浏览器中打开隐私咨询与删除申请页面。')
    } catch (_) { setNotice('复制失败，请长按下方地址复制。') }
  }
  return <View className='settings-row settings-row--stack'>
    <Text className='settings-row__label'>联系图语家 · 问题反馈</Text>
    <Text className='settings-row__hint'>请描述遇到的问题；不要附上患者姓名、病历、照片、密码或验证码。下方入口只在您主动操作时打开，请核对微信反馈页的内容、截图和日志后再提交。</Text>
    <Button
      id='product-support-feedback-button'
      openType='feedback'
      onError={() => setNotice('暂时无法打开微信反馈，请稍后重试，或在小程序右上角菜单查找反馈入口。')}
    >
      微信意见反馈
    </Button>
    <Text className='settings-row__hint'>账号或数据删除问题也可通过反馈联系处理。请先只说明申请类型，不要上传私人资料；提交申请不等于已经删除数据。</Text>
    {target ? <>
      <Text className='settings-row__hint'>{target.kind === 'email'
        ? '这是隐私咨询与账号/数据删除申请邮箱。请在你自己的邮件应用中发送申请，并主动查看回复；复制不等于提交，提交也不等于完成身份核验或实际删除。'
        : '这是隐私咨询与账号/数据删除申请网址。复制后请在浏览器中打开并登记，保存申请编号和查询码，之后主动回到该页面查看办理反馈；复制不等于提交，提交也不等于完成身份核验或实际删除。'}</Text>
      <Text selectable>{target.value}</Text>
      <Button onClick={copy}>{target.kind === 'email' ? '复制反馈邮箱' : '复制隐私咨询与删除申请网址'}</Button>
    </> : null}
    {notice && <Text>{notice}</Text>}
  </View>
}
