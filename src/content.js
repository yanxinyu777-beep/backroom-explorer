export const STORAGE_KEYS = {
  save: 'backrooms-save-v1',
  records: 'backrooms-records-v1',
};

export const introCards = [
  {
    title: '\u5931\u5e8f\u7684\u5207\u5165',
    description:
      '\u540e\u5ba4\u4e0d\u662f\u5355\u4e00\u8ff7\u5bab\uff0c\u800c\u662f\u7531\u65e0\u6570\u5c42\u7ea7\u7ec4\u6210\u7684\u5f02\u5e38\u7a7a\u95f4\u3002\u73b0\u5b9e\u7684\u88c2\u7f1d\uff0c\u9519\u8bef\u7684\u811a\u6b65\uff0c\u751a\u81f3\u60c5\u7eea\u672c\u8eab\uff0c\u90fd\u53ef\u80fd\u628a\u4f60\u62d6\u8fdb\u8fd9\u91cc\u3002',
    image:
      'https://images.unsplash.com/photo-1417816491410-d61e1546e539?q=80&w=1974&auto=format&fit=crop&ixlib=rb-4.0.3',
  },
  {
    title: '\u73af\u5883\u5148\u4e8e\u602a\u7269',
    description:
      '\u5728\u540e\u5ba4\uff0c\u771f\u6b63\u6740\u4eba\u7684\u5f80\u5f80\u4e0d\u662f\u7b2c\u4e00\u53ea\u5b9e\u4f53\uff0c\u800c\u662f\u9519\u8bef\u7684\u5224\u65ad\uff0c\u7f3a\u5931\u7684\u8865\u7ed9\uff0c\u88ab\u7a7a\u95f4\u8bef\u5bfc\u7684\u65b9\u5411\u611f\uff0c\u4ee5\u53ca\u90a3\u4e9b\u8ba9\u4f60\u653e\u677e\u8b66\u60d5\u7684\u77ed\u6682\u5b89\u9759\u3002',
    image: 'https://backrooms-wiki.wdfiles.com/local--files/level-2/2first.jpg',
  },
  {
    title: '\u6bcf\u5c42\u90fd\u6709\u89c4\u5219',
    description:
      '\u6709\u7684\u5c42\u7ea7\u8fd1\u4f3c\u5b9c\u5c45\uff0c\u6709\u7684\u50cf\u5de5\u4e1a\u5e9f\u5885\u3001\u65c5\u9986\u6216\u6cf3\u6c60\u8ff7\u5bab\u3002\u4f60\u4f1a\u9047\u5230\u5b9e\u4f53\u3001\u7ec4\u7ec7\u3001\u7269\u8d44\u548c\u5f02\u5e38\u73b0\u8c61\uff0c\u5b58\u6d3b\u4f9d\u8d56\u7684\u662f\u4f60\u80fd\u4e0d\u80fd\u8bfb\u61c2\u5f53\u4e0b\u7684\u89c4\u5219\u3002',
    image: 'https://backrooms-wiki.wdfiles.com/local--files/level-37/Poolrooms-1.jpg',
  },
];

export function formatClock(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

export function formatStamp(isoString) {
  return new Date(isoString).toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
