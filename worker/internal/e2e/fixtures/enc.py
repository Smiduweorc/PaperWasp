import uno,sys,time,subprocess
from com.sun.star.beans import PropertyValue
def P(n,v):
    p=PropertyValue(); p.Name=n; p.Value=v; return p
s=subprocess.Popen(['soffice','--headless','--accept=pipe,name=x;urp;','-env:UserInstallation=file:///tmp/p2','--norestore'])
ctx=uno.getComponentContext(); r=ctx.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver',ctx)
for i in range(60):
    try: c=r.resolve('uno:pipe,name=x;urp;StarOffice.ComponentContext'); break
    except Exception: time.sleep(.5)
d=c.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop',c)
for src,ext,flt in [('docx','docx','MS Word 2007 XML'),('docx','odt','writer8'),('docx','doc','MS Word 97'),('xlsx','xls','MS Excel 97'),('xlsx','xlsx','Calc MS Excel 2007 XML')]:
    doc=d.loadComponentFromURL(f'file:///fx/{src}.{src}','_blank',0,(P('Hidden',True),))
    doc.storeToURL(f'file:///fx/encrypted.{ext}',(P('FilterName',flt),P('Password','pw'))); doc.close(True)
s.kill()
