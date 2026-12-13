export function reviewerPdf(rate,kind='manual'){
    const text=(x,y,s)=>'BT /F1 10 Tf 1 0 0 1 '+x+' '+y+' Tm ('+s.replace(/([\\()])/g,'\\$1')+') Tj ET\n';
    const lines=(values,y)=>values.map((s,i)=>text(55,y-22*i,s)).join('');
    const grid=(x,rows,y)=>rows.flatMap((r,i)=>r.map((v,j)=>text(x[j],y-i*31,v))).join('');
    const pages=kind==='registry'?[
        lines(['Larkspur Field Registry','Field survey stations and their measurements.','Station inventory'],740)+
        grid([55,170,345,465],[['Station code','Habitat class','Depth (cm)','Sample count'],...Array.from({length:7},(_,i)=>['ST-'+(i+1),['Meadow','Wetland','Forest'][i%3],String(40+i*3),String(2+i)])],660)+
        lines(['All depths are measured in centimeters. The records describe the surveyed stations.'],365),
        lines(['Larkspur field protocol','Access classes and authorization rules'],740)+
        grid([55,240,410],[['Access class','Approver','Validity (days)'],['Visitor','Site manager','7'],['Researcher','Lead scientist','90']],650)+
        lines(['Only approved field staff may collect specimens. Surveyed surface area is 480 square meters.','The surveyed perimeter is 120 meters.'],500)
    ]:kind==='other'?[lines(['Quartzline training handbook.','This manual covers staff orientation and equipment cleaning.','The service certificate is valid for 90 days.'],720)]:[
        lines(['Asterflow Equipment Manual','Synthetic reviewer fixture. All rates exclude GST and delivery.'],740)+
        grid([55,160,330,435],[['Part code','Description','Unit','Unit rate (INR)'],['PX-741','Cooling relay','Piece',String(rate)],['PX-742','Control fuse','Piece','320']],660)+
        lines(['Only the shift supervisor may authorize a restart after a temperature alarm.','The supervisor must review the cooling log before authorizing the restart.','Calibration certificates remain valid for 180 days.'],500),
        lines(['Cooling unit measurements','The cooling unit has length 220 cm, width 84 cm and height 156 cm.','The assembled unit weighs 92 kg.'],740)+
        grid([55,245,345,445],[['Load (%)','25%','50%','100%'],['Output (kW)','2.5','5.0','10.0'],['Current (A)','4.0','8.0','16.0']],620)+
        lines(['Reserved parts have already been removed from available stock.','With 40 on hand and 8 reserved, 32 are available.','Issuing 5 reserved pieces leaves 35 on hand, 3 reserved and 32 available.'],450)
    ];
    const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids ['+pages.map((_,i)=>(4+i*2)+' 0 R').join(' ')+'] /Count '+pages.length+' >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    for(const [i,stream] of pages.entries()){objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+i*2)+' 0 R >>');objs.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream');}
    let body='%PDF-1.4\n',offsets=[0];for(const [i,obj] of objs.entries()){offsets.push(Buffer.byteLength(body));body+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';}const xref=Buffer.byteLength(body);
    body+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';return Buffer.from(body);
}
